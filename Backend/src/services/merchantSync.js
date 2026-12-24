'use strict';
const {QueryTypes}=require('sequelize');
const {client,configuration}=require('./merchantApi');
const {merchantCatalog,summarize}=require('./merchantCatalog');
const {
    mapMerchantCatalogueImages
}=require('./merchantCatalogueImages');
const {sequelize}=require('../models');
const {reconciliationReport}=require('./merchantContent');

async function synchronize({apply=false,config=configuration(),api=client({config}),catalog=merchantCatalog}={}) {
    if (apply && (!config.enabled || config.dryRun)) return {outcome:'skipped',reason:'WRITES_DISABLED'};
    if (!apply) {
        const rows=await mapMerchantCatalogueImages(
            await catalog(),
            {apply:false}
        );
        const previous=await sequelize.query(
            'SELECT offer_id,result,submitted_at FROM merchant_offer_sync',
            {type:QueryTypes.SELECT}
        );
        return {
            outcome:'dry-run',
            ...summarize(rows),
            reconciliation:reconciliationReport(rows,previous),
            offers:rows.map(({hash,...offer})=>offer)
        };
    }
    const connection=await sequelize.connectionManager.getConnection({type:'write'});
    const sql=connection.promise();
    let run,locked=false;
    try {
        const [[lock]]=await sql.query("SELECT GET_LOCK('southwest.merchant-sync',0) acquired");
        locked=Number(lock.acquired)===1;
        if (!locked) return {outcome:'skipped',reason:'RUNNING'};
        await sql.query("UPDATE merchant_sync_runs SET outcome='interrupted',finished_at=UTC_TIMESTAMP() WHERE outcome='running'");
        const [result]=await sql.query("INSERT INTO merchant_sync_runs(started_at,outcome) VALUES(UTC_TIMESTAMP(),'running')");
        run=result.insertId;
        const deadline=Date.now()+180000;

        await api.check();
        const rows=await mapMerchantCatalogueImages(
            await catalog(),
            {
                apply:true,
                deadline:Math.min(
                    deadline,
                    Date.now()+60000
                )
            }
        ), summary={...summarize(rows),submitted:0,failed:0,issues:0,deferred:0};
        const [previous]=await sql.query('SELECT offer_id, result, payload_hash, submitted_at > UTC_TIMESTAMP()-INTERVAL 25 DAY fresh FROM merchant_offer_sync');
        const state=new Map(previous.map(r=>[r.offer_id,r]));
        const pending=rows.filter(r=>{
            if (!r.payload) return false;
            const prior=state.get(r.offerId);
            return !(prior?.result==='submitted' &&
                prior.payload_hash===r.hash &&
                Number(prior.fresh)===1);
        });
        // Retry older failures after new work so one bad record cannot starve a catalog.
        pending.sort((a,b)=>Number(state.get(a.offerId)?.result==='failed')-Number(state.get(b.offerId)?.result==='failed'));
        for(const row of pending) {
            if (summary.submitted+summary.failed>=100 || Date.now()>deadline) {summary.deferred++;continue;}
            try {
                await api.insert(row.payload);
                await sql.query(`INSERT INTO merchant_offer_sync(offer_id,payload_hash,submitted_at,result,issue_codes) VALUES(?,?,UTC_TIMESTAMP(),'submitted',NULL)
                    ON DUPLICATE KEY UPDATE payload_hash=VALUES(payload_hash),submitted_at=VALUES(submitted_at),result='submitted',issue_codes=NULL`,[row.offerId,row.hash]);
                summary.submitted++;
            } catch(error) {
                const code=/^MERCHANT_[A-Z0-9_]+$/.test(error.message)?error.message:'MERCHANT_SYNC_ERROR';
                await sql.query(`INSERT INTO merchant_offer_sync(offer_id,result,issue_codes) VALUES(?,'failed',?)
                    ON DUPLICATE KEY UPDATE result='failed',issue_codes=VALUES(issue_codes)`,[row.offerId,JSON.stringify([code])]);
                summary.failed++;
            }
        }
        // Diagnostics failures must not invalidate successful submissions.
        if (process.env.MERCHANT_DIAGNOSTICS_ENABLED === 'true') {
            if (Date.now() < deadline - 30000) {
                try {
                    const {refreshDiagnostics} =
                        require('./merchantDiagnosticsStore');

                    summary.diagnostics = await refreshDiagnostics({
                        api,
                        config
                    });
                } catch {
                    summary.diagnostics = {
                        outcome: 'failed',
                        code: 'MERCHANT_DIAGNOSTICS_REFRESH_FAILED'
                    };
                }
            } else {
                summary.diagnostics = {
                    outcome: 'deferred'
                };
            }
        }

        const outcome=summary.failed || summary.deferred?'partial':'success';
        await sql.query('UPDATE merchant_sync_runs SET finished_at=UTC_TIMESTAMP(),outcome=?,summary=? WHERE id=?',[outcome,JSON.stringify(summary),run]);
        return {outcome,...summary};
    } catch(error) {
        if(run) await sql.query("UPDATE merchant_sync_runs SET finished_at=UTC_TIMESTAMP(),outcome='failed' WHERE id=?",[run]);
        throw error;
    } finally {
        try {if(locked) await sql.query("SELECT RELEASE_LOCK('southwest.merchant-sync')");}
        finally {await sequelize.connectionManager.releaseConnection(connection);}
    }
}
async function history() {
    return sequelize.query('SELECT id,started_at,finished_at,outcome,summary FROM merchant_sync_runs ORDER BY id DESC LIMIT 50',{type:QueryTypes.SELECT});
}
module.exports={synchronize,history};

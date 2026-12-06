'use strict';
const {sequelize}=require('../src/models');
const {synchronize}=require('../src/services/merchantSync');
async function main() {
    const args=process.argv.slice(2);
    if(args.length!==1 || !['--dry-run','--apply'].includes(args[0])) throw new Error('Use --dry-run or --apply');
    const result=await synchronize({apply:args[0]==='--apply'});
    console.log(JSON.stringify(result));
    if (result.outcome==='partial') process.exitCode=2;
}
main().catch(()=>{console.error('Merchant synchronization failed. Check the private run history.');process.exitCode=1;}).finally(()=>sequelize.close());

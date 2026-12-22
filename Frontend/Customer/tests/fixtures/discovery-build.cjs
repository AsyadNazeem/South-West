const products=Array.from({length:23},(_,index)=>{
 const id=index+1;
 return {id,slug:'fixture-cable-'+id,public_id:'6494822f-0ea2-477d-881c-'+String(id).padStart(12,'0'),item_name:'Fixture Cable '+id,category:id<=8?'Lightning Cables':'Accessories',category_id:id<=8?11:13,brand:'Fixture Brand',brand_id:12,price:4290,currency:'LKR',in_stock:true,available_quantity:4,image:'https://fixture.invalid/uploads/fixture.webp',images:[{url:'https://fixture.invalid/uploads/fixture.webp'}]};
});
const landings=[{ancestors:[],kind:'category',id:11,slug:'lightning-cables',name:'Lightning Cables'},{ancestors:[],kind:'category',id:13,slug:'accessories',name:'Accessories'},{ancestors:[],kind:'brand',id:12,slug:'fixture-brand',name:'Fixture Brand'}];
global.fetch=async input=>{
 const url=new URL(input);
 if(url.origin!=='https://fixture.invalid')throw Error('Unexpected fixture origin '+url.origin);
 const variant=url.pathname.match(/^\/api\/store\/products\/(\d+)\/variants$/);
 if(variant)return Response.json({success:true,data:[{id:Number(variant[1])+100,is_active:true,is_default:true,selling_price:4290,available_quantity:4,in_stock:true,currency:'LKR',images:products[0].images}]});
 if(url.pathname==='/api/store/landings')return Response.json({success:true,count:landings.length,data:landings});
 if(url.pathname==='/api/store/products')return Response.json({success:true,data:products,pagination:{hasMore:false,nextCursor:null}});
 throw Error('Unexpected fixture URL '+url.pathname);
};

const B='http://localhost:3460';
async function j(path,opts={},cookie=''){const r=await fetch(B+path,{...opts,headers:{'Content-Type':'application/json',Cookie:cookie,...(opts.headers||{})}});const t=await r.text();let d;try{d=JSON.parse(t)}catch{d=t}return{r,d}}
let {r,d}=await j('/api/setup',{method:'POST',body:JSON.stringify({username:'owner',password:'secret123'})});
let cookie=(r.headers.get('set-cookie')||'').split(';')[0];
if(!cookie){let x=await j('/api/login',{method:'POST',body:JSON.stringify({username:'owner',password:'secret123'})});cookie=(x.r.headers.get('set-cookie')||'').split(';')[0];}
const variants=Array.from({length:20},(_,i)=>({size:'M',color:'c'+i,sku:'SKU-'+i,purchase_price:100,sale_price:200,quantity:1000}));
await j('/api/products',{method:'POST',body:JSON.stringify({name:'LoadTest',variants})},cookie);
const vs=(await j('/api/variants',{},cookie)).d.variants.filter(v=>v.sku.startsWith('SKU-'));
console.log('variants',vs.length);
const N=Number(process.env.N||100);const t0=Date.now();let ok=0,fail=0;const times=[];
await Promise.all(Array.from({length:N},async(_,i)=>{const s=Date.now();const {r,d}=await j('/api/sales',{method:'POST',body:JSON.stringify({items:[{variant_id:vs[i%vs.length].id,qty:1},{variant_id:vs[(i+1)%vs.length].id,qty:1}]})},cookie);times.push(Date.now()-s);if(r.ok)ok++;else{fail++;console.log('fail',r.status,d)}}));
times.sort((a,b)=>a-b);
console.log(JSON.stringify({total_ms:Date.now()-t0,ok,fail,p50:times[50],p95:times[95],max:times[99],rps:Math.round(N/((Date.now()-t0)/1000))}));
const t1=Date.now();const rep=await j('/api/reports/summary?period=day',{},cookie);console.log('report_ms',Date.now()-t1,rep.d);

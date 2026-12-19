// Benchmark selector dispatch in Node with mock elements; not a browser conformance test.
// Usage: node --expose-gc benchmark/selector-dispatch.mjs /path/to/baseline.js src/index.js
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
globalThis.Node={ELEMENT_NODE:1};
globalThis.document={};
globalThis.MutationObserver=class {observe(){}};
if (!process.argv[2] || !process.argv[3]) throw Error('Provide baseline and candidate source paths');
const load = async path => (await import('data:text/javascript;base64,' + fs.readFileSync(path).toString('base64'))).default.constructor;
const baseline = await load(process.argv[2]);
const candidate = await load(process.argv[3]);
function el(tag, id, classes, attrs, native=[]) {
  return {nodeType:1, tagName:tag.toUpperCase(),id,classList:classes,attributes:Object.entries(attrs).map(([name,value])=>({name,value})),matches:s=>native.includes(s)};
}
function mutation(target,type='addedNodes',attributeName) {return {target,type,attributeName};}
for(const C of [baseline,candidate]){
  const o=new C(document), calls=[];
  const reg=(name,selector,types=['addedNodes'],attributeFilter)=>o.init({name,selector,types,attributeFilter,callback:()=>calls.push(name)});
  reg('global');reg('tag','input');reg('id','#x');reg('class','.active');reg('attr','[array]');reg('equal','[array="users"]');
  reg('compound','input#x.active[array]');reg('miss','input.inactive[array]');reg('list','.active, [array]');reg('complex','form > input');
  reg('complexMiss','section > input');reg('filtered','[array]',['attributes'],['array']);reg('unfiltered','input',['attributes']);
  const good=el('input','x',['active'],{array:'users'},['form > input']);
  o.executeCallbacks(mutation(good));
  assert.deepEqual(calls.sort(),['global','tag','id','class','attr','equal','compound','list','complex'].sort());
  calls.length=0;
  o.executeCallbacks(mutation(good,'attributes','array'));
  assert.deepEqual(calls.sort(),['filtered','unfiltered'].sort());
  calls.length=0;
  o.executeCallbacks(mutation(good,'attributes','key'));
  assert.deepEqual(calls,['unfiltered']);
  calls.length=0;
  o.uninit('compound');clearTimeout(o.debounceTimer);
  o.executeCallbacks(mutation(good));assert.ok(!calls.includes('compound'));
  o.removeObserver();calls.length=0;
  o.executeCallbacks(mutation(good));assert.ok(!calls.includes('compound'));
  assert.ok(!o.configByName.has('compound'));
  assert.doesNotThrow(()=>JSON.stringify(o.configByName.get('tag')));
}
console.log('Correctness: both variants passed 7 assertions each (mock DOM, not browser conformance).');
let sink=0;
const count=()=>{sink++};
const cases=[
 {name:'simple sparse hit',selectors:i=>['[field-'+i+']','.class-'+i,'#id-'+i][i%3],target:i=>el('div','id-'+i,['class-'+i],{['field-'+i]:'yes'}),regs:300,steps:50000},
 {name:'simple miss',selectors:i=>'[field-'+i+']',target:i=>el('div','none',['other'],{key:'x'}),regs:1000,steps:60000},
 {name:'compound sparse hit',selectors:i=>'input.class-'+i+'[array]',target:i=>el('input','x',['class-'+i],{array:'users'}),regs:100,steps:18000},
 {name:'compound shared anchor',selectors:i=>'input.class-'+i+'[array]',target:i=>el('input','x',['class-'+i],{array:'users'}),regs:1000,steps:2500},
 {name:'mixed CoCreate attributes',selectors:i=>['[array]','[object]','[key]','input.field-'+i+'[key]','[key="name"]','div.field-'+i][i%6],target:i=>el(i%2?'input':'div','x',['field-'+i],{array:'users',object:'1',key:'name'}),regs:120,steps:18000},
 {name:'attribute mutation filtered',selectors:i=>'input.field-'+i+'[array]',target:i=>el('input','x',['field-'+i],{array:'users',key:'name'}),regs:120,steps:15000,type:'attributes'},
 {name:'many compound hits',selectors:i=>'input.active[array]',target:i=>el('input','x',['active'],{array:'users'}),regs:100,steps:12000},
];
function prepare(C,c) {
 const o=new C(document);
 for(let i=0;i<c.regs;i++) o.init({types:[c.type||'addedNodes'], selector:c.selectors(i), attributeFilter:c.type?[i%4?'array':'key']:undefined,callback:count});
 const events=Array.from({length:Math.min(c.regs,300)},(_,i)=>mutation(c.target(i),c.type||'addedNodes',c.type?'array':undefined));
 return {o,events};
}
function run(p,n) {
 const old=sink,t=performance.now();
 for(let i=0;i<n;i++) p.o.executeCallbacks(p.events[i%p.events.length]);
 return {ms:performance.now()-t,hits:sink-old};
}
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
for(const c of cases.filter(c=>!process.argv[4] || c.name.includes(process.argv[4]))){
 c.steps=Math.ceil(c.steps/2); const a=prepare(baseline,c),b=prepare(candidate,c);
 const warm=Math.min(3000,c.steps);run(a,warm);run(b,warm);
 const first=run(a,100),second=run(b,100);assert.equal(first.hits,second.hits,c.name);
 const aa=[],bb=[];
 for(let i=0;i<7;i++){
  if(global.gc)global.gc();
  let x,y;
  if(i%2){y=run(b,c.steps);x=run(a,c.steps)}else{x=run(a,c.steps);y=run(b,c.steps)}
  assert.equal(x.hits,y.hits,c.name);aa.push(x.ms);bb.push(y.ms);
 }
 let am=median(aa),bm=median(bb);
 console.log(JSON.stringify({case:c.name,registrations:c.regs,mutations:c.steps,baselineMs:+am.toFixed(2),candidateMs:+bm.toFixed(2),changePct:+((bm/am-1)*100).toFixed(1),baselineRuns:aa.map(x=>+x.toFixed(2)),candidateRuns:bb.map(x=>+x.toFixed(2))}));
}



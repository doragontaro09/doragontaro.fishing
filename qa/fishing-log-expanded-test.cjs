'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = process.env.FISH_LOG_TEST_STDIN === '1'
  ? fs.readFileSync(0, 'utf8')
  : fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
const records = [...html.matchAll(/<article class="log-card" id="([^"]+)" data-log-keys="([^"]+)">([\s\S]*?)<\/article>/g)];
const all = ['20261228','20261225','20261222','20261216','20261215','20261213'].map(d => 'log-'+d);
const expected = {
  all, 'observation-only':['log-20261225'],
  catch:['log-20261213'], 'no-catch':['log-20261228','log-20261222','log-20261216','log-20261215'],
  '14g':['log-20261222','log-20261216'], '21g':['log-20261228'], '27g':['log-20261216','log-20261213'],
  calm:['log-20261216','log-20261213'], snag:['log-20261216'], 'long-runup':['log-20261228'],
  'wind-wave':['log-20261215'], 'uncertain-contact':['log-20261222']
};
let n = 0;
function eq(actual, expected, label){assert.deepStrictEqual(actual,expected,label);n++;}
eq(records.map(r => r[1]), all, 'order/unique IDs');
eq([...html.matchAll(/<option value="([^"]+)">/g)].map(r => r[1]),Object.keys(expected),'available filter keys');
eq(records.every(r => !r[0].split('>')[0].includes('hidden')), true, 'all six visible without JS');
eq(records.filter(r=>r[2].split(' ').includes('observation-only')).length, 1, 'one observation');
eq(records.filter(r=>r[1]==='log-20261225')[0][2], 'observation-only', 'observation excluded from catch/weight');
eq(records.filter(r=>r[1]==='log-20261215')[0][2], 'no-catch wind-wave', 'unknown Wedge weight untagged');
eq(records.filter(r=>r[1]==='log-20261222')[0][2], 'no-catch 14g uncertain-contact', 'uncertain contact distinguished');
const cards = records.map(r => ({id:r[1],hidden:false,getAttribute:n=>n==='data-log-keys'?r[2]:null}));
const events = {};
const cond = {value:'all',addEventListener:(e,fn)=>events[e]=fn};
const filter = {hidden:true}, status = {textContent:''}, empty = {hidden:true};
const elements = {logFilter:filter,logCondition:cond,logResults:{querySelectorAll:s=>{assert.equal(s,'.log-card');return cards}},logFilterStatus:status,logEmpty:empty};
const script = html.match(/\(function initLogFilter\(\)\{[\s\S]*?\n\}\)\(\);/)[0];
vm.runInNewContext(script,{document:{getElementById:id=>elements[id]},window:{addEventListener:(e,fn)=>events[e]=fn}});
eq(filter.hidden,false,'filter shown after initialization');
function verify(key,ids){
  const observations=ids.includes('log-20261225')?1:0;
  eq(cards.filter(c=>!c.hidden).map(c=>c.id),ids,key+' displayed IDs');
  eq(status.textContent, ids.length+' / 6件表示（釣行記録 '+(ids.length-observations)+'件・観察のみ '+observations+'件。16・17日は1件）',key+' count/status');
  eq(empty.hidden,ids.length!==0,key+' empty message');
}
verify('initial',all);
for(const [key,ids] of Object.entries(expected)){
  cond.value=key;events.change();verify(key,ids);
}
cond.value='unexpected';events.change();verify('empty',[]);
cond.value='observation-only';events.pageshow();verify('pageshow',expected['observation-only']);
cond.value='all';events.change();verify('reset',all);
console.log(n+'/'+n+' checks passed');

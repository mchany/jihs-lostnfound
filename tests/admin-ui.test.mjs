import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html=fs.readFileSync(new URL('../public/staff728419.html',import.meta.url),'utf8');
const js=fs.readFileSync(new URL('../public/js/admin.js',import.meta.url),'utf8');

test('admin markup follows CSP and uses password/numeric OTP fields without credential value attributes',()=>{
 assert.ok(!/\s(?:on[a-z]+|style)\s*=/i.test(html));
 const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
 assert.ok(scripts.length>0&&scripts.every(m=>/\bsrc="\//.test(m[1])&&!m[2].trim()));
 assert.ok(/id="adminToken" type="password" autocomplete="off"/.test(html));
 assert.ok(/id="adminOtp"[^>]*inputmode="numeric"[^>]*autocomplete="one-time-code"[^>]*maxlength="6"[^>]*pattern="\[0-9\]\{6\}"/.test(html));
 assert.ok(!/<input[^>]*\bvalue=/.test(html));
 assert.ok(html.includes('name="robots" content="noindex, nofollow"'));
 assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|localStorage|console\./.test(js));
});

test('all requested security headers are attached to the admin wildcard without weakening CSP',()=>{
 const text=fs.readFileSync(new URL('../public/_headers',import.meta.url),'utf8');
 assert.equal(text.split(/\r?\n/)[0],'/staff728419*');
 for(const directive of ["default-src 'self'","script-src 'self'","style-src 'self'","img-src 'self' blob:","connect-src 'self'","frame-ancestors 'none'","base-uri 'none'","form-action 'none'"]){assert.ok(text.includes(directive));}
 for(const header of ['X-Frame-Options: DENY','Referrer-Policy: no-referrer','X-Content-Type-Options: nosniff','Cache-Control: no-store','X-Robots-Tag: noindex'])assert.ok(text.includes(header));
 assert.ok(!text.includes('unsafe-inline')&&!text.includes('unsafe-eval'));
});

test('public navigation and page sources contain no administrator link',()=>{
 for(const path of ['index.html','detail.html','js/app.js','js/board.js']){
  const source=fs.readFileSync(new URL('../public/'+path,import.meta.url),'utf8');
  assert.ok(!/href=["'][^"']*\/(?:admin|staff728419)/.test(source));
 }
});

test('permanent deletion requires both named confirmations and cancellation at either step sends nothing',async()=>{
 const {runInNewContext}=await import('node:vm');
 const source=js.slice(js.indexOf('function controls(target)'),js.indexOf('async function loadPhoto'));
 for(const answers of [[false],[true,false],[true,true]]){
  const calls=[],requests=[];
  const context={deletionControls:new Set(),updateDeletion(){},openDetail(){},openForce(){},
   element(tag,className,text){return {tag,className,text,children:[],append(...nodes){this.children.push(...nodes);}};},
   operationButton(label,className,handler){return {label,className,handler,disabled:false};},
   window:{confirm(message){calls.push(message);return answers[calls.length-1]||false;}},
   perform(target,action){requests.push({target,action});}
  };
  runInNewContext(source+';globalThis.testControls=controls;',context);
  const target={type:'post',id:'test-only',label:'[TEST] 물품',hidden:true};
  const wrapper=context.testControls(target);
  const button=wrapper.children[0].children.find(button=>button.label==='영구 삭제');
  button.handler();
  assert.equal(calls.length,answers.length);
  assert.ok(calls.every(message=>message.includes(target.label)));
  assert.equal(requests.length,answers.length===2&&answers[1]?1:0);
 }
});

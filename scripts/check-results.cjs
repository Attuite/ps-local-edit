const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
 const browser = await chromium.launch({headless:true,channel:'chrome'});
 try {
  const page = await browser.newPage({viewport:{width:430,height:400}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
   window.sent=[];
   window.uxpHost={postMessage:message=>window.sent.push(JSON.parse(message))};
  });
  await page.goto(pathToFileURL(path.resolve('plugin/tasks.html')).href);
  await page.evaluate(()=>{
   const source='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
   const tasks=['1','2','3'].map(id=>({id,results:[{source}]}));
   window.dispatchEvent(new MessageEvent('message',{data:{type:'jobs',selectedJobId:'a',jobs:[{id:'a',tasks}]}}));
  });
  await page.waitForSelector('.result');
  assert.equal(await page.locator('.result').count(),3);
  const tops=await page.locator('.result').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));
  assert.equal(new Set(tops).size,1);

  await page.locator('.result img').first().click();
  await page.getByRole('button',{name:'回填候选图 2',exact:true}).click();
  await page.getByRole('button',{name:'保存原图',exact:true}).nth(2).click();
  await page.locator('.result img').first().click({button:'right'});
  await page.click('#context-save');
  assert.deepEqual(await page.evaluate(()=>window.sent
   .filter(message=>['preview','import','save'].includes(message.type))
   .map(({type,taskId})=>({type,taskId}))),[
   {type:'import',taskId:'1'},
   {type:'import',taskId:'2'},
   {type:'save',taskId:'3'},
   {type:'save',taskId:'1'},
  ]);
  assert.deepEqual(errors,[]);
  console.log('Candidate grid, click-to-apply, and original-image saving passed.');
 } finally {
  await browser.close();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});

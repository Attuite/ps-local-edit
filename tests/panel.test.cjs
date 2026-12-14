const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const api = require('../plugin/api');
const {TaskQueue}=require('../plugin/task-queue');const {pngRGBA}=require('../plugin/png');

function harness({ switchDocument = false, submissionFails = false, jobs = [], snapshots = {}, manualUploads = false } = {}) {
  const nodes = {}, local = new Map(), calls = [], writes = [], requests = [];
  local.set('lk888-jobs',JSON.stringify(jobs));
  const document = { readyState: 'interactive', addEventListener() {}, getElementById(id) { return nodes[id] ||= { value: id === 'prompt' ? '改成红色' : id === 'model' ? 'banana-2.1' : '', textContent: '', selectedIndex: -1, hidden: false, style: {}, postMessage(message) { this.lastMessage=JSON.parse(message); if(this.lastMessage.type==='prepareUploads' && !manualUploads){const request=this.lastMessage;queueMicrotask(()=>nodes['input-webview'].message({data:{type:'uploadsPrepared',requestId:request.requestId,images:request.images.map(data=>({data,width:request.frame.width,height:request.frame.height}))}}));} }, addEventListener(event, fn) { this[event] = fn; } }; } };
  const originalDoc = { id: 12, name: 'sample.psd', width: 1000, height: 800, mode: 'RGB', selection: { bounds: {left:150,top:120,right:350,bottom:240} } };
  const app = { activeDocument: originalDoc };
  const bounds = { left: 120, top: 90, right: 420, bottom: 290, width: 300, height: 200 };
  const mask = { width: 300, height: 200, components: 1, imageData: new Uint8Array(60000) };
  const capture = { bounds, maskData: mask, context: { documentId: 12, documentName: 'sample.psd', originalBounds: { left: 150, top: 120, right: 350, bottom: 240 } }, imageData: { sourceBounds: bounds, imageData: { width: 300, height: 200, components:4,getData:async()=>new Uint8Array(300*200*4), dispose() {} } } };
  const ps = {
    captureSelection: async () => capture,
    readUploadContext: async (_,strips) => strips.map(({left,top,right,bottom})=>({
      left,top,width:right-left,height:bottom-top,data:'data:image/png;base64,YQ=='
    })),
    placeBack: async (...args) => calls.push(args)
  };
  const dataFiles=new Map(Object.entries(snapshots));const folder={createFile:async name=>({write:async value=>dataFiles.set(name,value)}),getEntry:async name=>({read:async()=>dataFiles.get(name)})};
  const storage = { formats: { binary: 'binary' }, secureStorage: { getItem: async () => new Uint8Array(Buffer.from('test-key')) }, localFileSystem: { getDataFolder:async()=>folder,getTemporaryFolder: async () => ({ createFile: async () => ({ write: async value => writes.push(value) }) }), createSessionToken: () => 'session-token' } };
  const fetch = async (url, options) => {
    if (url.endsWith('/generate')) { requests.push(JSON.parse(options.body)); if (submissionFails) throw new Error('connection lost'); return { ok: true, json: async () => ({ task_id: requests.length===1?'existing-task':'task-'+requests.length }) }; }
    if (switchDocument) app.activeDocument = { ...originalDoc, id: 99 };
    return { ok: true, json: async () => ({ is_final: true, state: 'success', result_url: 'data:image/png;base64,YWJj' }) };
  };
  class Client extends api.MediaClient { constructor(key) { super(key, fetch); } }
  const context = { document, localStorage: { getItem: k => local.get(k) || null, setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k) }, setTimeout, clearTimeout, Uint8Array, console, fetch, require(name) {
    if (name === 'photoshop') return { app, imaging: { encodeImageData: async () => 'YWJj' }, constants: { DocumentMode: { RGB: 'RGB' } } };
    if (name === 'uxp') return { storage };
    if (name === './modules/ps') return ps;
    if(name==='./task-queue')return require('../plugin/task-queue');if(name==='./png')return {pngRGBA};if(name==='./upload-image')return require('../plugin/upload-image');if(name==='./image-geometry')return require('../plugin/image-geometry');
    if (name === './modules/fs') return { arrayBufferToBase64:v=>Buffer.from(v).toString('base64'), base64ToArrayBuffer: v => Uint8Array.from(Buffer.from(v, 'base64')).buffer };
    if (name === './api') return { ...api, MediaClient: Client };
    throw new Error(name);
  } };
  vm.runInNewContext(fs.readFileSync('plugin/main.js', 'utf8'), context);
  // init loads saved prompt; restore the user's entry for this run.
  nodes.prompt ||= document.getElementById('prompt');nodes.prompt.value = '改成红色';
  document.getElementById('quality'); document.getElementById('output-size');
  return { nodes, calls, writes, local, capture, requests, dataFiles, ready:async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));if(!jobs.length)nodes.prompt.value='改成红色';} };
}


test('selection uses lossless PNG and does not submit a task',async()=>{const h=harness();await h.ready();await h.nodes['capture-selection'].click();assert.match(h.nodes.preview.src,/^data:image\/png/);assert.equal(h.requests.length,0);});
test('generation releases editor and never auto imports results',async()=>{const h=harness();await h.ready();await h.nodes.generate.click();await h.ready();assert.equal(h.requests.length,1);assert.equal(h.calls.length,0);assert.equal(h.nodes.generate.disabled,false);assert.ok(JSON.parse(h.local.get('lk888-jobs'))[0].tasks[0].results.length);});
test('another region can submit while previous task remains in history',async()=>{const h=harness();await h.ready();await h.nodes.generate.click();await h.ready();await h.nodes['capture-selection'].click();h.nodes.prompt.value='修改另一区域';await h.nodes.generate.click();await h.ready();assert.equal(h.requests.length,2);assert.equal(JSON.parse(h.local.get('lk888-jobs')).length,2);assert.equal(h.calls.length,0);});
test('Nano Banana 2.1 sends the selected quality and aspect ratio for each task',async()=>{
 const h=harness();await h.ready();
 h.nodes.count.value='4';h.nodes.quality.value='2K';h.nodes['output-size'].value='16:9';
 await h.nodes.generate.click();await h.ready();
 assert.equal(h.requests.length,4);
 for(const {model,params} of h.requests){
  assert.equal(model,'banana-2.1');
  assert.equal(params.imageSize,'2K');
  assert.equal(params.aspectRatio,'16:9');
 }
 assert.equal(h.calls.length,0);
});

test('completed candidate can be added repeatedly into its original bounds',async()=>{const h=harness();await h.ready();await h.nodes.generate.click();await h.ready();const record=JSON.parse(h.local.get('lk888-jobs'))[0],message={type:'import',jobId:record.id,taskId:record.tasks[0].id,index:0};h.nodes['task-webview'].message({data:JSON.stringify(message)});await h.ready();assert.equal(h.calls.length,1);assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0][2])),h.capture.bounds);h.nodes['task-webview'].message({data:JSON.stringify(message)});await h.ready();assert.equal(h.calls.length,2);assert.deepEqual(JSON.parse(JSON.stringify(h.calls[1][2])),h.capture.bounds);assert.equal(h.requests.length,1);});
test('candidate cannot be inserted into a different Photoshop document',async()=>{const h=harness({switchDocument:true});await h.ready();await h.nodes.generate.click();await h.ready();const record=JSON.parse(h.local.get('lk888-jobs'))[0];h.nodes['task-webview'].message({data:JSON.stringify({type:'import',jobId:record.id,taskId:record.tasks[0].id,index:0})});await h.ready();assert.equal(h.calls.length,0);assert.match(h.nodes.status.textContent,/原文档/);});

test('history restores prompt and generation options in the same editor',async()=>{const h=harness();await h.ready();h.nodes.quality.value='2K';h.nodes['output-size'].value='3:4';await h.nodes.generate.click();await h.ready();const record=JSON.parse(h.local.get('lk888-jobs'))[0];await h.nodes['tab-edit'].click();assert.equal(h.nodes.prompt.value,'');h.nodes['task-webview'].message({data:JSON.stringify({type:'openJob',jobId:record.id})});await h.ready();assert.equal(h.nodes.prompt.value,'改成红色');assert.equal(h.nodes.quality.value,'2K');assert.equal(h.nodes['output-size'].value,'3:4');assert.equal(h.nodes.editor.style.display,'block');assert.equal(h.nodes['panel-title'].textContent,'局部改图 1');});
test('deleting history removes only the chosen local record',async()=>{const h=harness();await h.ready();await h.nodes.generate.click();await h.ready();const record=JSON.parse(h.local.get('lk888-jobs'))[0];h.nodes['task-webview'].message({data:JSON.stringify({type:'deleteJob',jobId:record.id})});await h.ready();assert.equal(JSON.parse(h.local.get('lk888-jobs')).length,0);assert.equal(h.requests.length,1);assert.equal(h.calls.length,0);});


test('history selector restores by record ID and saves the previous editor',async()=>{
 const h=harness();await h.ready();await h.nodes['tab-edit'].click();
 h.nodes.prompt.value='第一条修改';h.nodes.quality.value='2K';h.nodes['output-size'].value='3:4';
 const first=JSON.parse(h.local.get('lk888-jobs'))[0];
 await new Promise(resolve=>setTimeout(resolve,2));
 await h.nodes['tab-edit'].click();h.nodes.prompt.value='第二条修改';
 await h.nodes['history-webview'].message({data:JSON.stringify({type:'historySelect',jobId:first.id})});
 assert.equal(h.nodes['history-webview'].lastMessage.selectedJobId,first.id);
 assert.equal(h.nodes['history-webview'].lastMessage.busy,false);
 assert.equal(h.nodes['task-webview'].lastMessage.selectedJobId,first.id);
 assert.equal(h.nodes['input-webview'].lastMessage.prompt,'第一条修改');
 assert.equal(h.nodes.prompt.value,'第一条修改');assert.equal(h.nodes.quality.value,'2K');assert.equal(h.nodes['output-size'].value,'3:4');
 const jobs=JSON.parse(h.local.get('lk888-jobs'));
 assert.equal(jobs.length,2);assert.equal(jobs[0].prompt,'第二条修改');
 assert.equal(h.requests.length,0);assert.equal(h.calls.length,0);
});

test('switching 35 to 34 to 33 and back restores each title, image, prompt, options and results',async()=>{
 const jobs=[35,34,33].map(number=>({id:'fixture-'+number,captureRef:'fixture-'+number,title:'局部改图 '+number,number,prompt:'修改 '+number,model:'banana-2',quality:number===35?'auto':'2K',ratio:number===35?'original':'3:4',count:number===33?2:1,state:'ready',tasks:[{id:'task-'+number,state:'ready',results:[{source:'result-'+number}]}]}));
 const snapshots={};
 for(const job of jobs){snapshots[job.captureRef+'.json']=JSON.stringify({bounds:{width:job.number,height:10},context:{documentId:12},sourceImage:'source-'+job.number,references:[{name:'ref-'+job.number,data:'ref-image-'+job.number}],mask:{width:1,height:1}});snapshots[job.captureRef+'.bin']=new Uint8Array([255]).buffer;}
 const h=harness({jobs,snapshots});await h.ready();
 for(const number of [34,33,35,34]){
  await h.nodes['history-webview'].message({data:{type:'historySelect',jobId:'fixture-'+number}});
  const record=jobs.find(job=>job.number===number),input=h.nodes['input-webview'].lastMessage,results=h.nodes['task-webview'].lastMessage;
  assert.equal(h.nodes['history-webview'].lastMessage.selectedJobId,record.id);
  assert.equal(h.nodes['panel-title'].textContent,record.title);
  assert.equal(h.nodes.prompt.value,record.prompt);assert.equal(input.prompt,record.prompt);
  assert.equal(input.source.data,'source-'+number);assert.equal(input.references[0].name,'ref-'+number);
  assert.equal(h.nodes.quality.value,record.quality);assert.equal(h.nodes['output-size'].value,record.ratio);assert.equal(h.nodes.count.value,String(record.count));
  assert.equal(results.selectedJobId,record.id);assert.equal(results.jobs.find(job=>job.id===results.selectedJobId).tasks[0].results[0].source,'result-'+number);
 }
 assert.equal(h.requests.length,0);assert.equal(h.calls.length,0);
});

test('history ignores unknown IDs, malformed messages and other webviews',async()=>{
 const h=harness();await h.ready();await h.nodes['tab-edit'].click();const selected=h.nodes['history-webview'].lastMessage.selectedJobId;
 for(const event of [{data:'{'},{data:null},{data:{type:'historySelect',jobId:'missing'}},{source:h.nodes['input-webview'],data:{type:'historySelect',jobId:'missing'}}])await h.nodes['history-webview'].message(event);
 assert.equal(h.nodes['history-webview'].lastMessage.selectedJobId,selected);
 assert.equal(h.nodes['history-webview'].lastMessage.busy,false);
 assert.equal(h.requests.length,0);
});

test('old history without an input snapshot still restores prompt and selected results',async()=>{
 const record={id:'old-record',title:'局部改图 1',number:1,captureRef:'missing',prompt:'旧提示词',model:'banana-2',state:'ready',tasks:[{id:'old-task',state:'ready',results:[{source:'old-result'}]}]};
 const h=harness({jobs:[record]});await h.ready();await h.nodes['tab-edit'].click();
 await h.nodes['history-webview'].message({data:{type:'historySelect',jobId:record.id}});
 assert.equal(h.nodes.prompt.value,record.prompt);assert.equal(h.nodes['input-webview'].lastMessage.source,null);
 assert.equal(h.nodes['task-webview'].lastMessage.selectedJobId,record.id);
 assert.match(h.nodes.status.textContent,/提示词和结果已恢复/);
 assert.equal(h.nodes.model.value,'');
 assert.equal(h.requests.length,0);
});

function oversizedHistory(){
 const source='data:image/png;base64,'+'AAAA'.repeat(3333334),id='large-draft';
 const bounds={left:120,top:90,right:420,bottom:290,width:300,height:200};
 const meta={bounds,context:{documentId:12,documentName:'sample.psd',originalBounds:{left:150,top:120,right:350,bottom:240}},documentWidth:1000,documentHeight:800,sourceImage:source,references:[{name:'small.png',data:'data:image/png;base64,Yg=='}],mask:{width:300,height:200,components:1}};
 const h=harness({manualUploads:true,jobs:[{id,captureRef:id,title:'局部改图 1',number:1,prompt:'保持构图',model:'banana-2.1',state:'draft',tasks:[]}],snapshots:{[id+'.json']:JSON.stringify(meta),[id+'.bin']:new Uint8Array(60000).buffer}});
 return {h,source,id};
}

test('upload preflight scales model coordinates while preserving the original snapshot and mask',async()=>{
 const {h,source,id}=oversizedHistory();await h.ready();
 const submission=h.nodes.generate.click();await new Promise(resolve=>setImmediate(resolve));
 const request=h.nodes['input-webview'].lastMessage;
 assert.equal(request.type,'prepareUploads');assert.equal(request.images.length,1);assert.equal(h.requests.length,0);
 const compressed='data:image/jpeg;base64,YQ==';
 await h.nodes['input-webview'].message({data:{type:'uploadsPrepared',requestId:request.requestId,images:[{data:compressed,width:158,height:106}]}});
 await submission;
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].params.images[0],compressed);assert.equal(h.requests[0].params.images[1],'data:image/png;base64,Yg==');
 assert.equal(h.requests[0].prompt,'编辑图片1，保持完整画布宽高比例、构图与主体位置，修改范围相对像素坐标：19,18,119,78。其余图片按编号作为参考。修改要求：保持构图');
 assert.equal(h.requests[0].params.aspectRatio,'3:2');
 const saved=JSON.parse(h.local.get('lk888-jobs'))[0];
 assert.deepEqual(saved.imageBounds,{left:112,top:84,width:316,height:212});
 assert.equal(saved.uploadWidth,158);assert.equal(saved.uploadHeight,106);
 const snapshot=JSON.parse(h.dataFiles.get(id+'.json'));
 assert.equal(snapshot.sourceImage,source);assert.equal(snapshot.bounds.width,300);assert.equal(snapshot.mask.width,300);
 assert.equal(JSON.parse(h.local.get('lk888-jobs'))[0].captureWidth,300);
});

test('failed compression stops before a paid request and does not mark the draft uncertain',async()=>{
 const {h}=oversizedHistory();await h.ready();
 const submission=h.nodes.generate.click();await new Promise(resolve=>setImmediate(resolve));
 const request=h.nodes['input-webview'].lastMessage;
 await h.nodes['input-webview'].message({data:{type:'uploadsPrepared',requestId:request.requestId,error:'图片压缩失败，未提交生成。'}});
 await submission;
 assert.equal(h.requests.length,0);assert.equal(JSON.parse(h.local.get('lk888-jobs'))[0].state,'draft');
 assert.match(h.nodes.status.textContent,/压缩失败/);assert.equal(h.nodes.generate.disabled,false);
});

test('upload bridge rejects a distorted frame before a paid generation request',async()=>{
 const {h}=oversizedHistory();await h.ready();
 const submission=h.nodes.generate.click();await new Promise(resolve=>setImmediate(resolve));
 const request=h.nodes['input-webview'].lastMessage;
 await h.nodes['input-webview'].message({data:{type:'uploadsPrepared',requestId:request.requestId,images:[{data:'data:image/png;base64,YQ==',width:150,height:100}]}});
 await submission;
 assert.equal(h.requests.length,0);assert.match(h.nodes.status.textContent,/比例已改变/);
});

test('upload near a document edge shifts the frame, preserving the original crop and mask',async()=>{
 const h=harness();await h.ready();
 Object.assign(h.capture.bounds,{top:2,bottom:202});
 Object.assign(h.capture.context.originalBounds,{top:32,bottom:152});
 await h.nodes.generate.click();await h.ready();
 const record=JSON.parse(h.local.get('lk888-jobs'))[0];
 assert.deepEqual(record.imageBounds,{left:112,top:0,width:316,height:212});
 assert.equal(h.requests[0].prompt,'编辑图片1，保持完整画布宽高比例、构图与主体位置，修改范围相对像素坐标：38,32,238,152。其余图片按编号作为参考。修改要求：改成红色');
 assert.equal(h.requests[0].params.images.length,1);
 const snapshot=JSON.parse(h.dataFiles.get(record.captureRef+'.json'));
 assert.equal(snapshot.bounds.top,2);
 assert.equal(snapshot.mask.height,200);
});

test('history retains padding placement while the original mask and snapshot stay unchanged',async()=>{
 const h=harness();await h.ready();await h.nodes.generate.click();await h.ready();
 const record=JSON.parse(h.local.get('lk888-jobs'))[0];
 await h.nodes['tab-edit'].click();
 await h.nodes['history-webview'].message({data:{type:'historySelect',jobId:record.id}});
 await h.nodes['task-webview'].message({data:{type:'import',jobId:record.id,taskId:record.tasks[0].id,index:0}});await h.ready();
 assert.equal(h.calls.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0][4].imageBounds)),record.imageBounds);
 assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0][2])),h.capture.bounds);
 assert.equal(h.calls[0][3].width,h.capture.maskData.width);
});

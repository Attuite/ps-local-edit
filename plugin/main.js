const { app, imaging, constants, action } = require('photoshop');
const { storage, shell } = require('uxp');
const ps = require('./modules/ps');
const fileUtils = require('./modules/fs');
const { MODELS, NANO_BANANA_3, MediaClient, imageSources, unwrap, DEFAULT_CONNECTION, normalizeConnection, connectionKey } = require('./api');
const { TaskQueue, POLL_INTERVAL_MS }=require('./task-queue');
const { pngRGBA }=require('./png');
const {MAX_UPLOAD_BYTES,MAX_REFERENCE_BYTES,imageBytes}=require('./upload-image');
const {RATIOS,generationFrame,planUploadFrame}=require('./image-geometry');
let uploadRequest=null,uploadSequence=0;
// Only one block crosses the bridge at a time. Keep PNGs out of JSON,
// including the context strips read around a large selection.
function sendPngBlock(view,data){
 const pending=uploadRequest;
 if(!pending || pending.requestId!==data.requestId)return;
 try{
  const {index,offset}=data;
  const buffer=pending.buffers[index];
  if(!Number.isInteger(index) || !buffer || !Number.isInteger(offset) || offset<0 || offset>=buffer.byteLength)
   throw new Error('图片分块位置无效，未提交生成。');
  const bytes=new Uint8Array(buffer,offset,Math.min(1536*1024,buffer.byteLength-offset));
  view.postMessage(JSON.stringify({type:'pngBlock',requestId:data.requestId,index,offset,
    payload:fileUtils.arrayBufferToBase64(bytes)}));
 }catch(error){
  clearTimeout(pending.timer);uploadRequest=null;pending.reject(error);
 }
}
async function prepareUploads(images,frame){
 const prepared=images.map(data=>({data})),indices=[];
 images.forEach((data,index)=>{if((index===0 && frame) || imageBytes(data)>MAX_UPLOAD_BYTES)indices.push(index);});
 if(!indices.length)return prepared;
 status(frame?'正在按输出比例处理上传副本…':'图片超过 10MB，正在自动压缩上传副本…');
 const view=$('input-webview');
 if(!view.postMessage)throw new Error('图片压缩组件不可用，请重新打开面板。');
 if(uploadRequest)throw new Error('正在处理上一组图片，请稍后重试。');
 const requestId=++uploadSequence;
 const compressed=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{uploadRequest=null;reject(new Error('图片压缩超时，未提交生成，请缩小图片后重试。'));},90000);
  const buffers=[];
  const transfer=image=>typeof image==='string'?image:{index:buffers.push(image)-1,size:image.byteLength};
  uploadRequest={requestId,resolve,reject,timer,count:indices.length,frame,buffers};
  try{
   const sources=indices.map(index=>transfer(images[index]));
   const layout=frame && {...frame,context:frame.context?.map(part=>({...part,data:transfer(part.data)}))};
   view.postMessage(JSON.stringify({type:'prepareUploads',requestId,images:sources,frame:layout}));
  }
  catch(error){clearTimeout(timer);uploadRequest=null;reject(error);}
 });
 indices.forEach((index,i)=>{prepared[index]=compressed[i];});
 return prepared;
}
let queue=null, pageName='edit', selectedJobId=null;
async function saveCurrent(){const record=queue?.jobs.find(j=>j.id===selectedJobId);if(!record)return;record.prompt=$('prompt').value;record.model=$('model').value||record.model;record.quality=$('quality').value||'auto';record.ratio=$('output-size').value||'original';record.count=Number($('count').value)||1;if(capture&&sourceImage){await snapshot(record.captureRef);record.captureWidth=capture.bounds.width;record.captureHeight=capture.bounds.height;}queue.save();}
async function newDraft(){await saveCurrent();if(usesFixedModels() && !MODELS.some(model=>model.id===$('model').value))renderModels();const number=Math.max(0,...queue.jobs.map(j=>j.number||0))+1,id='region-'+Date.now();queue.jobs.unshift({id,captureRef:id,title:'局部改图 '+number,number,createdAt:Date.now(),state:'draft',tasks:[],prompt:'',count:1});selectedJobId=id;capture=null;sourceImage=null;references=[];$('prompt').value='';queue.save();navigatePage('edit');syncInputs();status('');}
const fs = storage.localFileSystem;
let capture = null, reference = null, busy = false, initialized = false;
let job = null;
let pauseRequested=false, modelList=MODELS.slice(), connection={...DEFAULT_CONNECTION};
function modelStorageKey(){return connectionKey(connection)==='lk888-key'?'lk888-models':'models:'+connectionKey(connection);}
function hiddenModelsKey(){return connectionKey(connection)==='lk888-key'?'lk888-hidden-models':'hidden-models:'+connectionKey(connection);}
function usesFixedModels(){return connectionKey(connection)==='lk888-key';}
function renderDropdown(id,items,selected=$(id).value){
 const node=$(id);
 if(!items.some(([value])=>value===selected))selected=items[0][0];
 if(document.createElement){
  const menu=document.createElement('sp-menu');
  menu.setAttribute('slot','options');
  for(const [value,label] of items){
   const item=document.createElement('sp-menu-item');
   item.setAttribute('value',value);
   item.textContent=label;
   if(value===selected)item.setAttribute('selected','');
   menu.appendChild(item);
  }
  node.innerHTML='';
  node.appendChild(menu);
 }
 node.value=selected;
}
function qualityOptions(model){
 if(connection.protocol==='openai')return [['auto','模型默认'],['low','低'],['medium','中'],['high','高']];
 const sizes=['1K','2K','4K'];
 if(model===NANO_BANANA_3)sizes.push('8K');
 return [['auto','模型默认'],...sizes.map(size=>[size,size])];
}
function selectQuality(value,label){
 $('quality').value=value;
 $('quality-label').textContent='清晰度 · '+label;
 for(const button of Array.from($('quality-options').children||[])){
  const active=button.getAttribute('data-quality')===value;
  button.className=active?'active':'';
  button.setAttribute('aria-pressed',String(active));
  if(active)button.setAttribute('selected','');
  else button.removeAttribute('selected');
 }
}
function renderQualities(selected=$('quality').value){
 const options=qualityOptions($('model').value);
 if(document.createElement){
  const group=$('quality-options');
  group.innerHTML='';
  for(const [value,label] of options){
   const button=document.createElement('sp-action-button');
   button.textContent=value==='auto'?'默认':label;
   button.setAttribute('data-quality',value);
   button.setAttribute('aria-label',label);
   button.disabled=busy;
   button.addEventListener('click',()=>{if(!busy)selectQuality(value,label);});
   group.appendChild(button);
  }
 }
 selectQuality(...(options.find(([value])=>value===selected)||options[0]));
}
function updateSizeSummary(){
 const size=$('output-size').value;
 $('size-summary').textContent='尺寸 · '+(!size || size==='original' || size==='auto'?'匹配选区':size.replace('x',' × '));
}
function loadConnectionModels(){
 modelList=connection.protocol==='openai'?[{id:'gpt-image-1.5',label:'GPT Image 1.5'}]:MODELS.slice();
 const fixed=usesFixedModels();
 if(!fixed){
  try{const saved=JSON.parse(localStorage.getItem(modelStorageKey())||'null');if(Array.isArray(saved)&&saved.length)modelList=saved;}catch(_){}
 }
 show('model-management',!fixed);
 renderModels();
 renderDropdown('output-size',connection.protocol==='openai'?[['auto','匹配选区'],['1024x1024','1024 × 1024'],['1536x1024','1536 × 1024'],['1024x1536','1024 × 1536']]:[['original','匹配选区'],...RATIOS.map(value=>[value,value])]);
 updateSizeSummary();
}
function connectionHint(){const openai=$('api-protocol').value==='openai';$('api-hint').textContent=openai?'需支持 POST /images/edits（同步图片编辑），Base URL 通常以 /v1 结尾。保存后生效；在下方添加你的图像模型。':'使用 LK888 的 /v1/media/generate 任务接口。保存后生效。';}
function renderModels(){renderDropdown('model',modelList.map(({id,label})=>[id,label||id]));renderQualities();$('models-status').textContent='已保存 '+modelList.length+' 个模型。';}
function saveModels(){localStorage.setItem(modelStorageKey(),JSON.stringify(modelList));renderModels();}
let references = [], sourceImage = null, settingsOpen = false;
function syncInputs(){
 const source=sourceImage && capture?{data:capture.thumbnail||sourceImage,name:capture.bounds.width+' × '+capture.bounds.height}:null;
 const selected=queue?.jobs.find(record=>record.id===selectedJobId);
 const isExistingTask=!!selected && selected.state!=='draft';
 $('selection-size').textContent=source?.name||'尚未读取';
 $('capture-selection').textContent=isExistingTask?'读取新选区':'读取选区';
 $('refresh-selection').textContent=isExistingTask?'读取新选区':'更新选区';
 show('selection-gate',!source,'flex');
 show('selection-hint',!source);
 show('refresh-selection',!!source,'inline-block');
 const view=$('input-webview');
 if(view.postMessage)view.postMessage(JSON.stringify({type:'state',source,references,prompt:$('prompt').value,busy}));
}
function archiveCompleted(){if(job && job.source && job.state!=='uncertain'){localStorage.setItem('lk888-last-result',JSON.stringify(job));job=null;saveJob();}}

function show(id, visible, display = "block") { const node = $(id); node.hidden = !visible; if (node.style) node.style.display = visible ? display : "none"; }
const $ = id => document.getElementById(id);
function status(message, error = false) {
 $('status').textContent=message;
 $('status').className=error?'error':'';
 show('status',!!message);
}
function saveJob() { if (job) localStorage.setItem('lk888-job', JSON.stringify(job)); else localStorage.removeItem('lk888-job'); }
async function checkForUpdate(){
 const {latestUpdate,downloadUpdate}=require('./updater');
 const platform=require('os').platform();
 const pluginFolder=await fs.getPluginFolder();
 const installed=JSON.parse(await(await pluginFolder.getEntry('manifest.json')).read()).version;
 status('正在检查更新…');
 const update=await latestUpdate(installed,platform);
 if(!update){status('当前版本 '+installed+'，没有可用更新。');return;}
 status('正在下载 '+update.version+' 安装包…');
 const buffer=await downloadUpdate(update);
 const folder=await fs.getTemporaryFolder();
 const file=await folder.createFile(update.version+'-'+update.assetName,{overwrite:true});
 await file.write(buffer,{format:storage.formats.binary});
 try{
  const error=await shell.openPath(file.nativePath,'启动已校验的局部改图 '+update.version+' 安装程序。请先保存打开的文档，安装后重启 Photoshop。');
  if(error)throw new Error(error);
 }catch(_){
  throw new Error('已下载并校验 '+update.version+'，未能启动安装程序。可从项目的 GitHub Releases 手动下载安装。');
 }
 status('已启动 '+update.version+' 安装程序。安装完成后保存文档并重启 Photoshop。');
}
function refresh() {
  tasksUI();
  $('generate').disabled = busy;
  $('generate').textContent = '生成';
  for(const button of Array.from($('quality-options').children||[]))button.disabled=busy;
  $('count').disabled = busy; $('output-size').disabled = busy;
  $('capture-selection').disabled=busy; $('refresh-selection').disabled=busy;
  show('pause-wait',false);
  $('model').disabled = busy; $('prompt').disabled = busy;
  $('add-reference').disabled = busy; $('clear-reference').disabled = busy;
  show('recovery',false);
  $('resume').disabled = busy || !job || !job.taskId;
  show('resume', !!(job && job.taskId));
  show('import-result', !!(job && job.source && capture && !job.imported));
  show('save-result', !!(job && job.source));
  $('import-result').disabled = busy; $('save-result').disabled = busy;
  $('reset-job').disabled = busy;
  $('check-update').disabled = busy;
  syncInputs();
}
async function key(config=connection) {
  try { const value = await storage.secureStorage.getItem(connectionKey(config)); return String.fromCharCode(...value); }
  catch (_) { throw new Error('请在设置中填写并保存 API Key。'); }
}
async function client(config=connection) { return new MediaClient(await key(config),fetch,config,fileUtils.base64ToArrayBuffer); }
async function withBusy(fn) {
  if (busy) return; busy = true; refresh();
  try { await fn(); } catch (error) { status(error?.message || '操作失败，请检查设置后重试。', true); }
  finally { busy = false; refresh(); }
}
async function download(source) {
  if (source.startsWith('data:image/')) return { buffer: fileUtils.base64ToArrayBuffer(source.split(',')[1]), ext: source.includes('image/jpeg') ? 'jpg' : source.includes('image/webp') ? 'webp' : 'png' };
  if (!/^https:\/\//.test(source)) throw new Error('结果地址必须使用 HTTPS。');
  let response;
  try { response = await fetch(source); } // No API credentials on image download.
  catch (_) { throw new Error('图片已生成，但下载结果时网络失败。请重试刚才的操作，不会重复生图。'); }
  if (!response.ok) throw new Error('结果下载失败，请稍后重新查询原任务。');
  const type = response.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error('结果地址没有返回图片，请核对平台返回格式。');
  return { buffer: await response.arrayBuffer(), ext: /jpeg/.test(type) ? 'jpg' : /webp/.test(type) ? 'webp' : 'png' };
}
function resultError(stage, error) {
  const detail = typeof error === 'string' ? error : error?.message;
  return new Error(detail ? stage + '：' + detail : stage + '。');
}
async function writeTemporaryResult(buffer, ext) {
  try {
    const folder = await fs.getTemporaryFolder();
    const file = await folder.createFile('result-' + Date.now() + '.' + ext, { overwrite: true });
    await file.write(buffer, { format: storage.formats.binary });
    return { folder, file };
  } catch (error) {
    throw resultError('写入候选图临时文件失败', error);
  }
}
async function importImage() {
  if (!capture || !job || !job.source) throw new Error('本次选区不可恢复。请保存结果后手动导入 PS。');
  if (job.imported) throw new Error('此结果已导入。结束任务记录后可再次生成。');
  const doc = app.activeDocument;
  if (!doc || doc.id !== capture.context.documentId || doc.name !== capture.context.documentName) throw new Error('请切回生成时的原文档，再点「导入结果」。');
  if (doc.width !== capture.documentWidth || doc.height !== capture.documentHeight) throw new Error('原画布尺寸已变化，请保存结果后手动导入，避免错位。');
  const { buffer, ext } = await download(job.source);
  if (!buffer.byteLength || buffer.byteLength > 60 * 1024 * 1024) throw new Error('图片为空或超过 60MB。');
  const { file } = await writeTemporaryResult(buffer, ext);
  await ps.placeBack('editableSo', file, capture.bounds, capture.maskData, { enabled: false, skipImageBlur: true });
  job.imported = true; if(job.tasks){const task=job.tasks.find(t=>t.id===job.taskId);if(task)task.imported=true;} saveJob();
  status('已添加独立图层与原选区蒙版。Ctrl+Z 可撤销。');
  // Permit a new run after a successful import, keep the result available until then.
  $('generate').disabled = false;
}
// Sample the existing pixel buffer before it is released, without decoding the saved PNG.
function captureThumbnail(width,height,pixels,channels){
 const scale=Math.min(1,96/Math.max(width,height));
 const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
 const small=new Uint8Array(w*h*channels);
 for(let y=0;y<h;y++){
  const row=Math.floor((y+.5)*height/h)*width;
  for(let x=0;x<w;x++){
   const offset=(row+Math.floor((x+.5)*width/w))*channels;
   for(let c=0;c<channels;c++)small[(y*w+x)*channels+c]=pixels[offset+c];
  }
 }
 return encodeCapture(w,h,small,channels);
}
async function saveThumbnail(id,image){
 try{
  const folder=await fs.getDataFolder();
  const entry=await folder.createFile(id+'.thumb',{overwrite:true});
  await entry.write(image);
 }catch(_){ /* A cache failure must not prevent saving the selection. */ }
}
let thumbnailRequest=null,thumbnailSequence=0;
function shrinkLegacyImage(image){
 return new Promise(resolve=>{
  const token=++thumbnailSequence;
  const finish=value=>{
   clearTimeout(timer);
   if(thumbnailRequest?.token===token)thumbnailRequest=null;
   resolve(value);
  };
  const timer=setTimeout(()=>finish(null),15000);
  thumbnailRequest={token,finish};
  try{$('input-webview').postMessage(JSON.stringify({type:'shrinkHistory',token,image}));}
  catch(_){finish(null);}
 });
}
async function historyPreview(view,{jobId,version,build}){
 const record=queue.jobs.find(job=>job.id===jobId);
 const reply={type:'historyPreview',jobId,version,image:null};
 const ref=record?.captureRef;
 if(record && jobId===selectedJobId && capture?.thumbnail)reply.image=capture.thumbnail;
 if(ref && !reply.image){
  try{
   const folder=await fs.getDataFolder();
   const cached=await (await folder.getEntry(ref+'.thumb')).read();
   if(cached.length<60000 && /^data:image\/(png|jpeg);base64,/.test(cached))reply.image=cached;
  }catch(_){}
  if(!reply.image && !build)reply.missing=true;
  if(!reply.image && build){
   let original=jobId===selectedJobId?sourceImage:null;
   if(!original)try{
    const folder=await fs.getDataFolder();
    const meta=JSON.parse(await(await folder.getEntry(ref+'.json')).read());
    if(meta.thumbnail)reply.image=meta.thumbnail;
    original=meta.sourceImage;
   }catch(_){}
   if(!original && !reply.image)for(const task of record.tasks||[]){
    original=task.results?.find(result=>result.source?.startsWith('data:image/'))?.source;
    if(original)break;
   }
   if(typeof original==='string' && original && !thumbnailRequest){
    reply.image=await shrinkLegacyImage(original);
    if(reply.image && queue.jobs.includes(record) && !(jobId===selectedJobId && capture?.thumbnail)){
     await saveThumbnail(ref,reply.image);
    }
   }
  }
 }
 view.postMessage(JSON.stringify(reply));
}
function syncHistory(){
 const view=$('history-webview');
 if(queue && view.postMessage)view.postMessage(JSON.stringify({type:'history',selectedJobId,busy,jobs:queue.jobs.map(({id,title})=>({id,title}))}));
}
function generationState(record,resultCount){
 if(!record)return '';
 const taskError=record.tasks.find(task=>task.error)?.error;
 const partial=resultCount?'已生成 '+resultCount+' 张。':'';
 switch(record.state){
  case 'submitting':return record.connection?.protocol==='openai'?'生成中…':'正在提交生成…';
  case 'running':return partial+(taskError?'部分任务暂未完成：'+taskError:'正在后台生成，可继续新建改图。');
  case 'uncertain':return partial+'提交状态未确认。请先到平台核对。'+(record.error?' '+record.error:'');
  case 'failed':return partial+(resultCount?'部分任务失败。':'生成失败。')+(taskError?' '+taskError:'');
  default:return '';
 }
}
function tasksUI(){
 if(!queue)return;
 syncHistory();
 const selected=queue.jobs.find(record=>record.id===selectedJobId);
 $('panel-title').textContent=selected?.title||'局部改图';
 const resultCount=selected?.tasks.reduce((total,task)=>total+task.results.length,0)||0;
 const message=generationState(selected,resultCount);
 const state=$('generation-state');
 if(state.textContent!==message)state.textContent=message;
 state.className=['failed','uncertain'].includes(selected?.state)?'error':'pending';
 show('generation-state',!!message);
 show('task-page',pageName!=='settings' && resultCount>0);
 const node=$('task-webview');
 if(node.postMessage){
  const jobs=selected?[{id:selected.id,tasks:selected.tasks.map(({id,results})=>({id,results}))}]:[];
  node.postMessage(JSON.stringify({type:'jobs',selectedJobId,busy,jobs}));
 }
}
function navigatePage(page){pageName=page;show('editor',page!=='settings');show('settings',page==='settings');show('selection-tools',page!=='settings','flex');$('settings-toggle').textContent=page==='settings'?'返回':'设置';tasksUI();}
function maskBuffer(bytes){
 if(!bytes.buffer)return bytes;
 return bytes.byteOffset===0 && bytes.byteLength===bytes.buffer.byteLength
   ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
}
async function writeCapture(id,region,image,refs){
 const {bounds,context,documentWidth,documentHeight,maskData,thumbnail}=region;
 const folder=await fs.getDataFolder();
 const binary=typeof image!=='string';
 const writeBinary=async(name,buffer)=>{
  const file=await folder.createFile(name,{overwrite:true});
  await file.write(buffer,{format:storage.formats.binary});
 };
 if(binary && region.savedPngId!==id)await writeBinary(id+'.png',image);
 await writeBinary(id==='selection'?'selection-mask.bin':id+'.bin',maskBuffer(maskData.imageData));
 const data=JSON.stringify({bounds,context,documentWidth,documentHeight,references:refs,
  ...(binary?{pngBytes:image.byteLength,thumbnail}:{sourceImage:image}),
  mask:{width:maskData.width,height:maskData.height,components:1,sourceBounds:maskData.sourceBounds}});
 const meta=await folder.createFile(id+'.json',{overwrite:true});
 await meta.write(data);
 if(binary)region.savedPngId=id;
 else if(id!=='selection'){
  try{await (await folder.getEntry(id+'.png')).delete();}catch(_){}
 }
}
async function snapshot(id){
 await writeCapture(id,capture,sourceImage,references);
 if(capture.thumbnail)await saveThumbnail(id,capture.thumbnail);
}
async function restoreCapture(id,forPlacement=false){
 const folder=await fs.getDataFolder(),meta=JSON.parse(await(await folder.getEntry(id+'.json')).read());
 const maskName=id==='selection'?'selection-mask.bin':id+'.bin';
 const bytes=await(await folder.getEntry(maskName)).read({format:storage.formats.binary});
 if(meta.pngBytes){
  if(forPlacement){
   try{meta.sourceFile=await folder.getEntry(id+'.png');}catch(_){}
  }else{
   try{
    const image=await(await folder.getEntry(id+'.png')).read({format:storage.formats.binary});
    if(image.byteLength!==meta.pngBytes || !meta.thumbnail)throw new Error('文件不完整');
    meta.sourceImage=image;
   }catch(error){
    throw resultError('无法读取本机大图快照，请重新读取选区',error);
   }
   meta.savedPngId=id;
  }
 }
 return {...meta,maskData:{...meta.mask,imageData:new Uint8Array(bytes)}};
}
function encodeCapture(width,height,pixels,components){
 const png=pngRGBA(width,height,pixels,components);
 // Large PNGs stay binary until the upload WebView asks for individual blocks.
 return png.byteLength>MAX_UPLOAD_BYTES?png:'data:image/png;base64,'+fileUtils.arrayBufferToBase64(png);
}
async function generate(){
 const prompt=$('prompt').value.trim();if(!prompt)throw new Error('请填写修改要求。');
 if(!capture || !sourceImage)await readSelection();$('prompt').value=prompt;
 if(!app.activeDocument || app.activeDocument.id!==capture.context.documentId)throw new Error('请读取当前文档选区。');
 const fixed=usesFixedModels();
 const model=$('model').value || (!fixed && modelList[0]?.id);
 if(!model || (fixed && !MODELS.some(item=>item.id===model)))throw new Error('请从下拉框选择当前可用的模型。');
 const params={},quality=$('quality').value||'auto',ratio=$('output-size').value||(connection.protocol==='openai'?'auto':'original');
 if(!qualityOptions(model).some(([value])=>value===quality))throw new Error('此模型不支持所选清晰度，请重新选择。');
 if(connection.protocol==='openai'){
  if(!['auto','1024x1024','1536x1024','1024x1536'].includes(ratio))throw new Error('此历史记录使用其他接口参数，请重新选择尺寸。');
  params.quality=quality;
 }else{
  if(!['original',...RATIOS].includes(ratio))throw new Error('此历史记录使用其他接口参数，请重新选择尺寸。');
  if(quality!=='auto')params.image_size=quality;
 }
 const existing=queue.jobs.find(j=>j.id===selectedJobId);const id=existing?.state==='draft'?existing.id:'region-'+Date.now(),region=capture.context.originalBounds,b=capture.bounds;
 const doc=app.activeDocument;
 if(doc.width!==capture.documentWidth || doc.height!==capture.documentHeight || doc.name!==capture.context.documentName)throw new Error('原文档或画布尺寸已改变，请重新读取选区。');
 const target=generationFrame(b.width,b.height,connection.protocol,model,ratio,quality);
 const {frame,imageBounds,strips}=planUploadFrame(target,b,doc.width,doc.height);
 Object.assign(params,frame.params);
 if(strips.length)status('正在读取原图周边画面…');
 const parts=await ps.readUploadContext(capture,strips,encodeCapture);
 const context=parts.map(part=>({...part,left:part.left-imageBounds.left,top:part.top-imageBounds.top}));
 const originals=[sourceImage,...references.map(r=>r.data)],uploads=await prepareUploads(originals,{...frame,context});
 const scale=uploads[0].width/frame.width;
 const coordinates=[region.left-imageBounds.left,region.top-imageBounds.top,region.right-imageBounds.left,region.bottom-imageBounds.top].map(value=>Math.round(value*scale));
 await snapshot(id);
 const instruction='编辑图片1，保持完整画布宽高比例、构图与主体位置，修改范围相对像素坐标：'+coordinates.join(',')+'。其余图片按编号作为参考。修改要求：'+prompt;
 const record={id,title:existing?.state==='draft'?existing.title:'局部改图 '+(Math.max(0,...queue.jobs.map(j=>j.number||0))+1),number:existing?.state==='draft'?existing.number:Math.max(0,...queue.jobs.map(j=>j.number||0))+1,quality,ratio,model,prompt,count:Math.max(1,Math.min(4,parseInt($('count').value||'1',10)||1)),createdAt:Date.now(),captureWidth:b.width,captureHeight:b.height,captureRef:id,tasks:[],state:'submitting',instruction};
 record.imageBounds=imageBounds;
 record.outputParams={...params};record.uploadWidth=uploads[0].width;record.uploadHeight=uploads[0].height;
 record.connection={...connection};
 const previousJobId=selectedJobId;
 selectedJobId=id;
 status('');
 try { await queue.submit(record,uploads.map(image=>image.data),params); }
 catch(error){if(!queue.jobs.some(item=>item.id===id))selectedJobId=previousJobId;throw error;}
 syncInputs();navigatePage('edit');queue.tick('submitted');
}
async function openHistory(id){
 if(selectedJobId!==id)await saveCurrent();
 const record=queue.jobs.find(job=>job.id===id);
 if(!record)return;
 record.closed=false;
 selectedJobId=id;
 tasksUI();
 let restoreError='';
 try{capture=await restoreCapture(record.captureRef);}catch(error){
  capture=null;
  if(error?.message?.startsWith('无法读取本机大图快照'))restoreError=error.message;
 }
 sourceImage=capture?.sourceImage||null;
 references=capture?.references||[];
 if(!sourceImage && capture){
  try{
   const folder=await fs.getDataFolder(),meta=JSON.parse(await(await folder.getEntry('selection.json')).read());
   if(meta.context.documentId===capture.context.documentId && JSON.stringify(meta.bounds)===JSON.stringify(capture.bounds))sourceImage=meta.sourceImage;
  }catch(_){}
 }
 $('prompt').value=record.prompt;
 $('model').value=usesFixedModels() && !MODELS.some(model=>model.id===record.model)?'':record.model;
 renderQualities(record.quality||'auto');
 $('output-size').value=record.ratio||'original';
 updateSizeSummary();
 $('count').value=String(record.count||1);
 navigatePage('edit');
 syncInputs();
 const message=restoreError||(!sourceImage && record.tasks.length?'旧记录未保存输入缩略图。提示词和结果已恢复。':'');
 const modelHint=!$('model').value && usesFixedModels()?'再次生成前请选择模型。':'';
 status([message,modelHint].filter(Boolean).join(' '));
}
let resolveTarget=null;
function confirmTarget(name,path,width,height){
 status('');
 $('target-description').textContent='记录缺少完整路径，请核对当前文档和原选区位置。\n'+name+' · '+width+' × '+height+' px\n'+(path||'无法获取当前路径');
 show('confirm-target',true);
 return new Promise(resolve=>{
  resolveTarget=accepted=>{
   resolveTarget=null;
   show('confirm-target',false);
   resolve(accepted);
  };
 });
}
async function candidateAction(data){const record=queue.jobs.find(j=>j.id===data.jobId),task=record?.tasks.find(t=>t.id===data.taskId),result=task?.results[data.index];if(!result)throw new Error('结果不存在。');
 let region,target;
 if(data.type==='import'){
  const doc=app.activeDocument;
  if(!doc)throw new Error('请先打开任务对应的文档。');
  target={documentId:doc.id,documentName:doc.name,documentPath:ps.documentPath(doc),
   documentWidth:doc.width,documentHeight:doc.height};
  try{region=await restoreCapture(record.captureRef,true);}
  catch(error){throw resultError('无法读取本机保存的原选区和蒙版，可保存原图后手动导入',error);}
  const {documentName,documentPath}=region.context;
  if(target.documentName!==documentName)throw new Error('原文档为「'+documentName+'」，当前是「'+target.documentName+'」。请切回原文档。');
  if(target.documentWidth!==region.documentWidth || target.documentHeight!==region.documentHeight)
   throw new Error('原画布为 '+region.documentWidth+' × '+region.documentHeight+'，当前为 '+target.documentWidth+' × '+target.documentHeight+'，无法按原坐标回填。');
  if(documentPath && documentPath!==target.documentPath)
   throw new Error('无法匹配原文件路径，请打开：'+documentPath);
  if(!documentPath && !await confirmTarget(documentName,target.documentPath,region.documentWidth,region.documentHeight)){
   status('已取消回填。');
   return;
  }
  if(app.activeDocument?.id!==target.documentId)throw new Error('当前文档已切换，请重新点击结果图片。');
  status('正在回填到原选区…');
 }
 let image;
 try { image = await download(result.source); }
 catch (error) { throw resultError('读取候选图失败', error); }
 const {buffer,ext}=image;
 if(data.type==='save'){const file=await fs.getFileForSaving('AI-'+task.id+'-'+(data.index+1)+'.'+ext,{types:[ext]});if(file){await file.write(buffer,{format:storage.formats.binary});status('已保存原图。');}return;}
 const {folder,file}=await writeTemporaryResult(buffer,ext);
 let sourceFile, registration;
 const selection = region.context.originalBounds;
 try {
   let referenceFile=region.sourceFile;
   if (selection && region.sourceImage?.startsWith('data:image/png;base64,')) {
     try {
       sourceFile = await folder.createFile('source-' + Date.now() + '.png', {overwrite: true});
       await sourceFile.write(fileUtils.base64ToArrayBuffer(region.sourceImage.slice('data:image/png;base64,'.length)), {format: storage.formats.binary});
       referenceFile = sourceFile;
     } catch (error) {
       console.warn('Could not prepare source image for registration:', error);
     }
   }
   registration = await ps.placeBack(
     'editableSo', file, region.bounds, region.maskData,
     {enabled: false, skipImageBlur: true, imageBounds: record.imageBounds},
     {sourceFile: referenceFile, selection, ...target}
   );
 } finally {
   if (sourceFile) {
     try { await sourceFile.delete(); }
     catch (error) { console.warn('Could not remove temporary source image:', error); }
   }
 }
 result.imported = true;
 try { queue.save(); }
 catch (error) { throw resultError('图层已回填，但未能保存任务状态', error); }
 if (registration?.adjusted) status('已按原图结构校正缩放和位置，并添加图层。');
 else if (registration) status('已核对原图结构并按原位添加图层。');
 else status('已按任务坐标添加图层。对应结构不足，无法确认对齐，可在 Photoshop 中微调。');
}
async function readSelection() {
  const doc=app.activeDocument;
  if(!doc?.selection?.bounds)throw new Error('请先在 PS 用框选或套索圈出区域。');
  const {width:documentWidth,height:documentHeight}=doc;
  status('正在读取 PS 选区…');
  let stage='读取 PS 选区和蒙版';
  try{
    const next=await ps.captureSelection('copyMerged',false,false,{tight:true,padding:8,bandPixels:4*1024*1024});
    const {bounds,imageData:result,...rest}=next;
    const {imageData,sourceBounds,raster}=result;
    const layout=raster||imageData;
    const region={...rest,bounds,documentWidth,documentHeight};
    let image;
    try{
      if(!layout || layout.width!==bounds.width || layout.height!==bounds.height ||
         (sourceBounds && (sourceBounds.left!==bounds.left || sourceBounds.top!==bounds.top))){
        throw new Error('选区包含空白边界，暂时无法准确对齐。请换用图片内部的选区。');
      }
      stage='读取选区像素';
      const pixels=raster?raster.pixels:await imageData.getData({chunky:true});
      stage='编码选区快照';
      region.thumbnail=captureThumbnail(bounds.width,bounds.height,pixels,layout.components);
      image=encodeCapture(bounds.width,bounds.height,pixels,layout.components);
    }finally{
      if(raster)raster.pixels=null;
      imageData?.dispose();
    }
    stage='保存本机选区快照';
    if(queue && queue.jobs.find(job=>job.id===selectedJobId)?.state!=='draft')await newDraft();
    if(fs.getDataFolder){
      // Save large images once under their draft ID instead of duplicating them
      // in the legacy selection cache and again when submitting the draft.
      if(selectedJobId && (typeof image!=='string' || capture?.savedPngId===selectedJobId)){
        // A replacement can overwrite the previous file before metadata is
        // committed. Never let the previous in-memory crop reuse that file.
        if(capture)delete capture.savedPngId;
        await writeCapture(selectedJobId,region,image,references);
        await saveThumbnail(selectedJobId,region.thumbnail);
      }else await writeCapture('selection',region,image);
    }
    capture=region;
    sourceImage=image;
    stage='显示选区预览';
    $('preview').src=region.thumbnail;
    show('preview-box',true);
    status('');
    syncInputs();
  }catch(error){
    const reason=/invalid (?:typed )?array length|invalid string length|array buffer allocation failed/i.test(error?.message)
      ?'选区数据过大或可用内存不足，请缩小选区后重试。':error;
    throw resultError(stage+'失败',reason);
  }
}
async function addFiles(files) {
  for (const file of files) {
    if (references.length >= 5) throw new Error('最多添加5张参考图。');
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['png','jpg','jpeg','webp'].includes(ext)) throw new Error('请添加 PNG、JPG 或 WebP 图片。');
    const buffer = await file.read({format:storage.formats.binary});
    if (buffer.byteLength > MAX_REFERENCE_BYTES) throw new Error('单张参考图超过 60MB，请先缩小文件。');
    const [image]=await prepareUploads(['data:image/'+(ext==='jpg'?'jpeg':ext)+';base64,'+fileUtils.arrayBufferToBase64(buffer)]);
    references.push({name:file.name,data:image.data});
  }
  const container=$('reference-thumbs');
  container.innerHTML='';
  references.forEach((ref,i)=>{const tile=document.createElement('div');tile.className='thumb';const badge=document.createElement('span');badge.className='badge';badge.textContent=String(i+2);const img=document.createElement('img');img.src=ref.data;const label=document.createElement('span');label.className='hint';label.textContent=ref.name;tile.appendChild(badge);tile.appendChild(img);tile.appendChild(label);container.appendChild(tile);});
  show('clear-reference', references.length>0);
  status('已添加 '+references.length+' 张参考图，可在提示词中用图片编号引用。');
}
function settingsPage(open){settingsOpen=open;navigatePage(open?'settings':'edit');}

async function init() {
  if (initialized) return; initialized = true;
  try { job = JSON.parse(localStorage.getItem('lk888-job') || 'null'); } catch (_) {}
  if (job && !job.imported && fs.getDataFolder) {
    try {
      const meta=await restoreCapture('selection');
      capture=meta;
      sourceImage=meta.sourceImage;
      $('preview').src=meta.thumbnail||sourceImage;
      $('selection-size').textContent=meta.bounds.width+' × '+meta.bounds.height;
    } catch (_) {}
  }
  $('prompt').value = localStorage.getItem('lk888-prompt') || '';
  try{connection=normalizeConnection(JSON.parse(localStorage.getItem('api-connection')||'null')||DEFAULT_CONNECTION);}catch(_){connection={...DEFAULT_CONNECTION};}
  $('api-protocol').value=connection.protocol;$('api-base').value=connection.baseUrl;connectionHint();loadConnectionModels();
  $('api-protocol').addEventListener('change',()=>{const base=$('api-base').value.trim();if(!base || ['https://api.lk888.ai','https://api.openai.com/v1'].includes(base))$('api-base').value=$('api-protocol').value==='openai'?'https://api.openai.com/v1':DEFAULT_CONNECTION.baseUrl;connectionHint();});
  $('pause-wait').addEventListener('click',()=>{pauseRequested=true;status('正在暂停等待，原任务会保留。');});
  $('refresh-models').addEventListener('click',()=>withBusy(async()=>{const items=await (await client()).models();if(!items.length)throw new Error('API 返回的模型列表为空，已保留现有列表。');const deleted=JSON.parse(localStorage.getItem(hiddenModelsKey())||'[]');const map=new Map(modelList.map(m=>[m.id,m]));items.forEach(m=>{if(!deleted.includes(m.id))map.set(m.id,m);});modelList=Array.from(map.values());saveModels();status('已从 API 读取 '+items.length+' 个模型。模型是否支持改图以平台实际响应为准。');}));
  $('add-model').addEventListener('click',()=>{const id=$('model-id').value.trim();if(!id){status('请填写模型 ID。',true);return;}const label=$('model-label').value.trim()||id;modelList=modelList.filter(m=>m.id!==id);modelList.push({id,label});const hidden=JSON.parse(localStorage.getItem(hiddenModelsKey())||'[]').filter(m=>m!==id);localStorage.setItem(hiddenModelsKey(),JSON.stringify(hidden));saveModels();status('已添加模型 '+label);});
  $('delete-model').addEventListener('click',()=>{const id=$('model-id').value.trim();if(!id)return;if(modelList.length===1){status('至少保留一个模型。',true);return;}modelList=modelList.filter(m=>m.id!==id);const hidden=JSON.parse(localStorage.getItem(hiddenModelsKey())||'[]');if(!hidden.includes(id))hidden.push(id);localStorage.setItem(hiddenModelsKey(),JSON.stringify(hidden));saveModels();status('已删除该模型。');});
  let jobs=[];try{jobs=JSON.parse(localStorage.getItem('lk888-jobs')||'[]');}catch(_){}
  if(job && !jobs.some(j=>j.id==='legacy-'+job.createdAt)){
    const migrated={...job,id:'legacy-'+job.createdAt,captureRef:'selection',captureWidth:capture?.bounds.width||0,captureHeight:capture?.bounds.height||0,tasks:(job.tasks?.length?job.tasks:[{id:job.taskId,source:job.source}]).filter(t=>t.id).map(t=>({...t,state:t.source?'ready':'running',results:(t.sources|| (t.source?[t.source]:[])).map(source=>({source,imported:!!t.imported}))})),state:job.source?'ready':job.state};if(capture){await snapshot(migrated.id);migrated.captureRef=migrated.id;}jobs.unshift(migrated);localStorage.removeItem('lk888-job');job=null;
  }
  queue=new TaskQueue({jobs,persist:value=>localStorage.setItem('lk888-jobs',JSON.stringify(value)),client,onChange:tasksUI});queue.save();
  $('target-accept').addEventListener('click',()=>resolveTarget?.(true));
  $('target-cancel').addEventListener('click',()=>resolveTarget?.(false));
  $('tab-edit').addEventListener('click',()=>withBusy(newDraft));
  const historyView=$('history-webview'),historyTarget=typeof window!=='undefined'?window:historyView;
  let historyOpen=false;
  function dismissHistory(){
   if(historyOpen)historyView.postMessage(JSON.stringify({type:'historyDismiss'}));
  }
  document.addEventListener('click',event=>{
   if(event.target!==historyView)dismissHistory();
  },true);
  historyTarget.addEventListener('message',event=>{
   if(event.source && event.source!==historyView)return;
   let data=event.data;try{if(typeof data==='string')data=JSON.parse(data);}catch(_){return;}
   if(!data)return;
   if(data.type==='historyReady' || data.type==='historyExpand'){
    const open=data.type==='historyExpand' && data.open===true;
    historyOpen=open;
    historyView.style.height=open?'420px':'36px';
    $('tab-edit').style.display=open?'none':'';
    if(data.type==='historyReady')syncHistory();
    return;
   }
   if(data.type==='historyPreview' && typeof data.jobId==='string' && Number.isInteger(data.version))return historyPreview(historyView,data);
   if(data.type==='historySelect' && typeof data.jobId==='string' && data.jobId!==selectedJobId && queue.jobs.some(record=>record.id===data.jobId))return withBusy(()=>openHistory(data.jobId));
  });
  historyView.addEventListener('loaderror',()=>status('历史记录选择器加载失败，请重新打开面板。',true));
  const taskView=$('task-webview'),taskTarget=typeof window!=='undefined'?window:taskView;
  taskTarget.addEventListener('message',event=>{
   if(event.source && event.source!==taskView)return;
   let data=event.data;
   try{if(typeof data==='string')data=JSON.parse(data);}catch(_){return;}
   if(!data)return;
   if(data.type==='historyDismiss')return dismissHistory();
   if(data.type==='tasksReady'){tasksUI();return;}
   if(data.type==='taskHeight'){
    if(taskView.style)taskView.style.height=Math.max(80,Math.min(900,Math.ceil(Number(data.height)||240)))+'px';
    return;
   }
   if(data.type==='openJob'){withBusy(()=>openHistory(data.jobId));return;}
   if(data.type==='deleteJob'){withBusy(async()=>{const record=queue.jobs.find(j=>j.id===data.jobId);queue.jobs=queue.jobs.filter(j=>j.id!==data.jobId);if(selectedJobId===data.jobId)selectedJobId=null;queue.save();if(record?.captureRef && /^(region|legacy)-/.test(record.captureRef)){const folder=await fs.getDataFolder();for(const ext of ['.json','.bin','.thumb','.png'])try{await(await folder.getEntry(record.captureRef+ext)).delete();}catch(_){}}status('已删除本机历史记录。已提交的平台任务不会因此取消。');});return;}
   if(data.type==='dimensions'){const result=queue.jobs.find(j=>j.id===data.jobId)?.tasks.find(t=>t.id===data.taskId)?.results[data.index];if(result && (result.width!==data.width || result.height!==data.height)){result.width=data.width;result.height=data.height;localStorage.setItem('lk888-jobs',JSON.stringify(queue.jobs));}return;}
   if(data.type==='query'){const record=queue.jobs.find(j=>j.id===data.jobId);if(record)record.tasks.filter(t=>t.state==='running').forEach(t=>queue.query(record,t));return;}
   if(['import','save'].includes(data.type) && data.jobId===selectedJobId)withBusy(()=>candidateAction(data));
  });
  taskView.addEventListener('loaderror',()=>status('结果区加载失败，请重新打开面板。',true));
  if(typeof setInterval!=='undefined')setInterval(()=>queue.tick(),POLL_INTERVAL_MS);
  queue.jobs.forEach((j,i)=>{j.number ||= queue.jobs.length-i;j.title ||= '局部改图 '+j.number;});
  queue.tick('startup');settingsPage(false);if(queue.jobs.length)await openHistory(queue.jobs[0].id);
  $('export-timings').addEventListener('click',()=>withBusy(async()=>{
    const file=await fs.getFileForSaving('局部改图-耗时记录-'+Date.now()+'.json',{types:['json']});
    if(file){await file.write(JSON.stringify(queue.exportTimings(),null,2));status('耗时记录已导出，不含密钥、提示词或图片。');}
  }));
  $('inspect-status').addEventListener('click',()=>withBusy(async()=>{
    const record=queue.jobs.find(j=>(j.connection?.protocol||'lk888')==='lk888' && j.tasks.length);
    if(!record)throw new Error('暂无可查询的 LK888 历史任务；不会创建新任务。');
    status('正在检查已有任务状态，不提交生图。');
    await queue.query(record,record.tasks[record.tasks.length-1],'diagnostic');
    const queries=record.timing.queries,last=queries[queries.length-1];
    status(!last.endedAt?'已有状态查询尚未返回，可稍后导出记录。':last.outcome==='error'?'状态查询失败，耗时已记录，请导出查看。':'状态查询完成，用时 '+((last.endedAt-last.startedAt)/1000).toFixed(2)+' 秒，可导出记录。');
  }));
  $('settings-toggle').addEventListener('click', () => settingsPage(!settingsOpen));
  $('check-update').addEventListener('click',()=>withBusy(checkForUpdate));
  const inputView=$('input-webview');
  const messageTarget=typeof window !== 'undefined' ? window : inputView;
  messageTarget.addEventListener('message',event=>{
    if(event.source && event.source!==inputView)return;
    let data=event.data;try{if(typeof data==='string')data=JSON.parse(data);}catch(_){return;}
    if(!data || typeof data.type!=='string')return;
    if(data.type==='historyDismiss')return dismissHistory();
    if(data.type==='historySmall'){
     if(thumbnailRequest && thumbnailRequest.token===data.token){
      const value=data.image;
      thumbnailRequest.finish(typeof value==='string' && value.length<60000 && value.startsWith('data:image/jpeg;base64,')?value:null);
     }
     return;
    }
    if(data.type==='readPngBlock')return sendPngBlock(inputView,data);
    if(data.type==='uploadsPrepared'){
      if(!uploadRequest || data.requestId!==uploadRequest.requestId)return;
      const pending=uploadRequest;uploadRequest=null;clearTimeout(pending.timer);
      try{
        if(data.error)throw new Error(String(data.error));
        if(!Array.isArray(data.images) || data.images.length!==pending.count)throw new Error('图片压缩返回数量不正确，未提交生成。');
        for(const image of data.images){if(!image || imageBytes(image.data)>MAX_UPLOAD_BYTES || !Number.isInteger(image.width) || image.width<1 || !Number.isInteger(image.height) || image.height<1)throw new Error('图片压缩结果无效，未提交生成。');}
        if(pending.frame){const image=data.images[0],frame=pending.frame;if(image.width>frame.width || image.height>frame.height || image.width*frame.height!==image.height*frame.width)throw new Error('上传图片比例已改变，未提交生成。');}
        pending.resolve(data.images);
      }catch(error){pending.reject(error);}
      return;
    }
    if(data.type==='ready'){console.log('LK888 local image input ready');syncInputs();return;}
    if(data.type==='height'){if(inputView.style)inputView.style.height=Math.max(110,Math.min(350,Math.ceil(Number(data.height)||170)))+'px';return;}
    if(data.type==='prompt'){if(typeof data.value==='string'){$('prompt').value=data.value.slice(0,20000);localStorage.setItem('lk888-prompt',$('prompt').value);}return;}
    if(data.type!=='addReferences' && data.type!=='removeReference')return;
    return withBusy(async()=>{
    if(data.type==='addReferences'){
      if(!Array.isArray(data.references) || data.references.length+references.length>5)throw new Error('最多添加5张参考图。');
      for(const ref of data.references){if(!ref || imageBytes(ref.data)>MAX_UPLOAD_BYTES)throw new Error('参考图片格式或大小无效。');}
      references.push(...data.references.map(ref=>({data:ref.data,name:String(ref.name||'截图.png').slice(0,150)})));syncInputs();status('已添加参考图，可用图片编号引用。');
    }
    if(data.type==='removeReference' && Number.isInteger(data.index)){references.splice(data.index,1);syncInputs();}
    });
  });
  inputView.addEventListener('loaderror',()=>{const error=new Error('图片输入区加载失败，请重新打开面板。');if(uploadRequest){const pending=uploadRequest;uploadRequest=null;clearTimeout(pending.timer);pending.reject(error);}status(error.message,true);});
  $('restore-result').addEventListener('click',()=>{if(job && !job.imported && !job.source){status('先处理当前任务。',true);return;}const saved=localStorage.getItem('lk888-last-result');if(!saved){status('暂无上次结果。');return;}job=JSON.parse(saved);capture=null;sourceImage=null;saveJob();refresh();status('已恢复上次结果，可点击保存结果。');});
  $('back-editor').addEventListener('click', () => settingsPage(false));
  $('capture-selection').addEventListener('click', () => withBusy(readSelection));
  $('refresh-selection').addEventListener('click', () => withBusy(readSelection));
  $('save-key').addEventListener('click', () => withBusy(async () => {
    const config=normalizeConnection({protocol:$('api-protocol').value,baseUrl:$('api-base').value});
    const value=$('api-key').value.trim();if(value)await storage.secureStorage.setItem(connectionKey(config),value);
    connection=config;localStorage.setItem('api-connection',JSON.stringify(config));$('api-base').value=config.baseUrl;$('api-key').value='';loadConnectionModels();connectionHint();status(value?'连接已保存，密钥仅保存在本机安全存储。':'连接已保存。首次使用该地址时，请填写并保存它的 API Key。');
  }));
  $('test-key').addEventListener('click', () => withBusy(async () => { await (await client()).balance(); status('已保存连接的鉴权请求成功，图片编辑能力需以生成结果为准。'); }));
  $('prompt').addEventListener('input', () => localStorage.setItem('lk888-prompt', $('prompt').value));
  $('model').addEventListener('change',event=>{
    const chosen=modelList[event.target.selectedIndex];
    if(chosen && event.target.value!==chosen.id)event.target.value=chosen.id;
    renderQualities();
  });
  $('output-size').addEventListener('change',updateSizeSummary);
  $('size-toggle').addEventListener('click',()=>{
    const toggle=$('size-toggle');
    const expanded=toggle.getAttribute('aria-expanded')!=='true';
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.textContent=expanded?'收起':'调整尺寸';
    show('size-options',expanded);
  });
  $('generate').addEventListener('click', () => withBusy(async()=>{
    $('generate').textContent='正在准备…';
    await generate();
  }));
  $('resume').addEventListener('click', () => withBusy(async () => { if (job.source) { if (capture && !job.imported) await importImage(); else status('结果已保留。点击保存结果下载图片。'); return; } await queue.tick('manual'); }));
  $('import-result').addEventListener('click', () => withBusy(importImage));
  $('save-result').addEventListener('click', () => withBusy(async () => {
    const sources=job.tasks ? job.tasks.filter(t=>t.source).map(t=>t.source) : (job.sources || [job.source]);
    if(sources.length>1){const folder=await fs.getFolder();if(!folder)return;for(let i=0;i<sources.length;i++){const {buffer,ext}=await download(sources[i]);const file=await folder.createFile('AI-'+job.createdAt+'-'+(i+1)+'.'+ext,{overwrite:false});await file.write(buffer,{format:storage.formats.binary});}status('已保存 '+sources.length+' 张结果。');return;}
    const { buffer, ext } = await download(job.source);
    const file = await fs.getFileForSaving('AI-result.' + ext, { types: [ext] });
    if (file) { await file.write(buffer, { format: storage.formats.binary }); status('结果已保存。'); }
  }));
  $('reset-job').addEventListener('click', () => {
    if (busy) return;
    if (!$('reset-confirm').checked) { status('请先在平台确认原任务，再勾选设置中的确认项。', true); return; }
    job = null; saveJob(); $('reset-confirm').checked = false; status('已结束本机任务记录。不会取消平台任务。'); refresh();
  });
  $('add-reference').addEventListener('click',()=>withBusy(async()=>{const files=await fs.getFileForOpening({types:['png','jpg','jpeg','webp'],allowMultiple:true});if(files)await addFiles(Array.isArray(files)?files:[files]);}));
  $('clear-reference').addEventListener('click',()=>{references=[];$('reference-thumbs').innerHTML='';show('clear-reference',false);});
  $('dropzone').addEventListener('dragover',event=>{event.preventDefault();});
  $('dropzone').addEventListener('drop',event=>{event.preventDefault();const files=event.dataTransfer && event.dataTransfer.uxpEntries;if(files && files.length)withBusy(()=>addFiles(Array.from(files)));else status('当前 PS 未提供拖入文件，请点击添加图片。',true);});
  if(action && action.addNotificationListener) action.addNotificationListener(['set','select','deselect'],()=>{
    if(busy || sourceImage)return;
    try { $('selection-hint').textContent=app.activeDocument?.selection.bounds?'已检测到选区，可以读取。':'在 Photoshop 中用框选或套索圈出要修改的区域。'; }catch(_){}
  }).catch(()=>{});
  if (job) status(job.imported ? '上次结果已导入，可以继续生成。' : job.taskId ? '存在未结束任务：' + job.taskId + '。请查询原任务。' : '上次提交状态不确定，请先到平台确认任务。');
  refresh();

}
document.addEventListener('DOMContentLoaded', init);
if (document.readyState === 'complete' || document.readyState === 'interactive') init();

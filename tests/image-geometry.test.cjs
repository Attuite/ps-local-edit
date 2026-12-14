const assert = require('node:assert/strict');
const {test} = require('node:test');
const {generationFrame, planUploadFrame, uniformScale} = require('../plugin/image-geometry');

test('real context shifts inward at edges and covers exactly the available pixels', () => {
 const target=generationFrame(300,200,'lk888','banana-2.1','original');
 for(const [left,top,w,h,x,y] of [
  [100,100,500,400,92,94], [2,1,500,400,0,0], [200,200,500,400,184,188],
  [0,0,300,200,-8,-6], [3,1,308,202,-5,-5]
 ]){
  const crop={left,top,width:300,height:200};
  const {frame,imageBounds,strips}=planUploadFrame(target,crop,w,h);
  assert.deepEqual(imageBounds,{left:x,top:y,width:316,height:212});
  assert.equal(frame.left+x,left);assert.equal(frame.top+y,top);
  const rects=[{left,top,right:left+300,bottom:top+200},...strips];
  for(const [i,r] of rects.entries()){
   assert.ok(r.left>=Math.max(0,x) && r.top>=Math.max(0,y));
   assert.ok(r.right<=Math.min(w,x+316) && r.bottom<=Math.min(h,y+212));
   for(const s of rects.slice(0,i))assert.ok(r.right<=s.left || s.right<=r.left || r.bottom<=s.top || s.bottom<=r.top);
  }
  assert.equal(rects.reduce((n,r)=>n+(r.right-r.left)*(r.bottom-r.top),0),Math.min(w,316)*Math.min(h,212));
 }
});

test('Banana input padding matches actual output pixels without stretching the source', () => {
 const frame = generationFrame(2022,1348,'lk888','banana-2','original');
 assert.deepEqual(frame.params,{aspect_ratio:'3:2'});
 assert.equal(frame.width,2054);assert.equal(frame.height,1378);
 assert.equal(frame.left,16);assert.equal(frame.top,15);
 const scale = uniformScale(2528,1696,frame);
 assert.equal(2528*scale,frame.width);assert.equal(1696*scale,frame.height);
});

test('clipped and portrait selections get padding on the correct axes', () => {
 for(const [w,h] of [[1996,1568],[1348,2022],[307,307],[1,1]]){
  const f=generationFrame(w,h,'lk888','banana-2','original');
  assert.ok(f.width>=w && f.height>=h);
  assert.ok(f.left>=0 && f.top>=0);
  assert.ok(f.left+w<=f.width && f.top+h<=f.height);
  assert.equal(f.width*f.unitHeight,f.height*f.unitWidth);
 }
 const f=generationFrame(1996,1568,'lk888','banana-2','original');
 assert.deepEqual(f.params,{aspect_ratio:'5:4'});
 assert.equal(f.width*1856,f.height*2304);
});

test('explicit sizes and OpenAI auto both constrain generation and preserve the entire input', () => {
 for(const [protocol,selected,params] of [
  ['lk888','16:9',{aspect_ratio:'16:9'}],
  ['openai','auto',{size:'1536x1024'}],
  ['openai','1024x1536',{size:'1024x1536'}]
 ]){
  const f=generationFrame(2022,1348,protocol,'banana-2',selected);
  assert.deepEqual(f.params,params);
  assert.ok(f.width>=2022 && f.height>=1348);
 }
});

test('fill-back fits images uniformly and rejects invalid dimensions', () => {
 assert.equal(uniformScale(2048,2048,{width:307,height:307}),307/2048);
 assert.ok(uniformScale(400,200,{width:200,height:101})>0);
 for(const value of [0,-1,NaN,Infinity]) assert.throws(()=>uniformScale(value,100,{width:100,height:100}),/尺寸无效/);
 assert.throws(()=>generationFrame(100,100,'openai','custom','4:3'),/不支持/);
});

test('fill-back accepts rounding differences and substantially different aspect ratios', () => {
 const frame = {width:1849,height:1032};
 assert.equal(uniformScale(2693,1504,frame),1032/1504);
 assert.equal(uniformScale(2693,1504,{width:1849,height:1849}),1849/2693);
 assert.equal(uniformScale(1504,2693,frame),1032/2693);
});

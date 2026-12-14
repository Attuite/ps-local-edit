const {NANO_BANANA_3} = require('./api');

const RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16'];
// Gemini's named ratios use rounded pixel grids, not exact mathematical ratios.
// https://ai.google.dev/gemini-api/docs/image-generation#aspect_ratios_and_image_size
const BANANA_PIXELS = [[1024,1024], [1264,848], [848,1264], [1200,896], [896,1200], [1152,928], [928,1152], [1376,768], [768,1376]];
const OPENAI_SIZES = ['1024x1024', '1536x1024', '1024x1536'];

function positiveDimensions(width, height) {
 if (![width, height].every(value => Number.isFinite(value) && value > 0)) throw new Error('图片尺寸无效。');
}

function generationFrame(width, height, protocol, model, selected, quality = 'auto') {
 positiveDimensions(width, height);
 // Banana 3's 5:4 and 4:5 grids differ between 1K and the higher tiers.
 const banana3Pixels = ['auto', '1K'].includes(quality) ? [1120, 895] : [2272, 1817];
 const banana3Ratios = {'5:4': banana3Pixels, '4:5': [banana3Pixels[1], banana3Pixels[0]]};
 const options = protocol === 'openai'
  ? OPENAI_SIZES.map(value => ({value, pixels:value.split('x').map(Number)}))
  : RATIOS.map((value, index) => {
    const pixels = model === NANO_BANANA_3 ? banana3Ratios[value] : /^banana-(2(?:\.1)?|pro)$/.test(model) ? BANANA_PIXELS[index] : null;
    return {value, pixels: pixels || value.split(':').map(Number)};
   });
 let option;
 if (selected === 'original' || selected === 'auto') {
  const distance = item => Math.abs(Math.log(width * item.pixels[1] / (height * item.pixels[0])));
  option = options.reduce((best, item) => distance(item) < distance(best) ? item : best);
 } else option = options.find(item => item.value === selected);
 if (!option) throw new Error('此接口不支持所选输出比例，请重新选择尺寸。');
 const gcd = (a, b) => b ? gcd(b, a % b) : a;
 const divisor = gcd(...option.pixels), unitWidth = option.pixels[0] / divisor, unitHeight = option.pixels[1] / divisor;
 const units = Math.ceil(Math.max(width / unitWidth, height / unitHeight));
 const frameWidth = units * unitWidth, frameHeight = units * unitHeight;
 return {width:frameWidth, height:frameHeight, left:Math.floor((frameWidth-width)/2), top:Math.floor((frameHeight-height)/2), sourceWidth:width, sourceHeight:height, unitWidth, unitHeight,
  params:protocol === 'openai' ? {size:option.value} : {aspect_ratio:option.value}};
}

// Keep the entire saved crop. For an oversized frame, keep the entire
// document instead, sharing any unavoidable padding between its two edges.
function planUploadFrame(frame, capture, docWidth, docHeight) {
 positiveDimensions(docWidth, docHeight);
 const origin = (start, offset, size, limit) => {
  const gap = limit - size;
  return Math.max(Math.min(0, gap), Math.min(start - offset, Math.max(0, gap)));
 };
 const left = origin(capture.left, frame.left, frame.width, docWidth);
 const top = origin(capture.top, frame.top, frame.height, docHeight);
 const x0 = Math.max(0, left), y0 = Math.max(0, top);
 const x1 = Math.min(docWidth, left + frame.width), y1 = Math.min(docHeight, top + frame.height);
 const right = capture.left + capture.width, bottom = capture.top + capture.height;
 if (capture.left < x0 || capture.top < y0 || right > x1 || bottom > y1) {
  throw new Error('原选区超出当前画布，请重新读取选区。');
 }
 const strips = [];
 function add(left, top, right, bottom) {
  if (right > left && bottom > top) strips.push({left, top, right, bottom});
 }
 add(x0, y0, x1, capture.top);
 add(x0, bottom, x1, y1);
 add(x0, capture.top, capture.left, bottom);
 add(right, capture.top, x1, bottom);
 return {
  imageBounds: {left, top, width:frame.width, height:frame.height},
  frame: {...frame, left:capture.left-left, top:capture.top-top},
  strips
 };
}

function uniformScale(width, height, bounds) {
 positiveDimensions(width, height);
 positiveDimensions(bounds.width, bounds.height);
 return Math.min(bounds.width / width, bounds.height / height);
}

module.exports = {RATIOS, generationFrame, planUploadFrame, uniformScale};

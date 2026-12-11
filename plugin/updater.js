const sha256 = require('./modules/third-party/js-sha256');

const REPOSITORY = 'Attuite/ps-local-edit';
const RELEASE_API = 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest';
const MAX_PACKAGE_BYTES = 16 * 1024 * 1024;

function releaseVersion(tag) {
 const match = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(tag || '');
 if (!match) throw new Error('无法识别插件的版本号。');
 return match.slice(1).map(Number);
}

function newerThan(candidate, installed) {
 const current = releaseVersion(installed);
 const latest = releaseVersion(candidate);
 for (let index = 0; index < current.length; index++) {
  if (latest[index] !== current[index]) return latest[index] > current[index];
 }
 return false;
}

async function fetchWithTimeout(url, options, read) {
 const controller = new AbortController();
 const timeout = setTimeout(() => controller.abort(), 60000);
 try {
  const response = await fetch(url, {credentials:'omit',signal:controller.signal,...options});
  return await read(response);
 } catch (error) {
  if (controller.signal.aborted) throw new Error('连接 GitHub 超时，请稍后重试。');
  throw error;
 } finally {
  clearTimeout(timeout);
 }
}

async function latestUpdate(installed, platform) {
 const release = await fetchWithTimeout(
  RELEASE_API, {redirect:'error',headers:{Accept:'application/vnd.github+json','Cache-Control':'no-cache','User-Agent':'ps-local-edit-updater'}},
  async response => {
   if (response.status === 404) return null;
   if (response.status === 403 || response.status === 429) {
    throw new Error('GitHub 更新查询暂时受限，请稍后重试。');
   }
   if (!response.ok) throw new Error('查询 GitHub 版本失败（HTTP '+response.status+'）。');
   return response.json();
  }
 );
 if (!release || release.draft || release.prerelease || !newerThan(release.tag_name, installed)) return null;

 const assetName = /^win/.test(platform || '') ? 'ps-local-edit-setup.exe' : 'ps-local-edit.ccx';
 const asset = release.assets?.find(item => item.name === assetName && item.state === 'uploaded');
 const url = 'https://github.com/' + REPOSITORY + '/releases/download/' + release.tag_name + '/' + assetName;
 if (!asset || asset.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '') ||
     !Number.isInteger(asset.size) || asset.size <= 0 || asset.size > MAX_PACKAGE_BYTES) {
  throw new Error('新版附件 '+assetName+' 或 SHA-256 校验信息不完整，请联系维护者。');
 }
 return {version:releaseVersion(release.tag_name).join('.'),assetName,url,size:asset.size,digest:asset.digest.slice(7).toLowerCase()};
}

async function downloadUpdate(update) {
 return fetchWithTimeout(update.url, {redirect:'follow'}, async response => {
  if (!response.ok) throw new Error('下载更新失败（HTTP '+response.status+'）。');
  const length = Number(response.headers.get('content-length'));
  if (length && length !== update.size) throw new Error('安装包大小与发布记录不符。');
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== update.size || sha256.create().update(new Uint8Array(buffer)).hex() !== update.digest) {
   throw new Error('安装包校验失败，请重新检查更新。');
  }
  return buffer;
 });
}

module.exports = {latestUpdate,downloadUpdate};

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// Q115-②：视频附件通道（上游 v0.2.1 attachments.mjs 移植）；图片路径保持我方 PIL 校验不变。
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const STILL_IMAGE_FTYP_BRANDS = new Set([
  'avif', 'avis', 'heic', 'heix', 'hevc', 'hevx',
  'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'miaf',
]);

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function attachmentKind(meta) {
  if (meta?.kind === 'video' || meta?.kind === 'image') return meta.kind;
  return String(meta?.mime || '').startsWith('video/') ? 'video' : 'image';
}

export function inspectVideo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) throw Error('invalid video');
  // MP4 / MOV: ISO BMFF `ftyp` box at offset 4 (reject still-image HEIF/AVIF brands).
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = buf.readUInt32BE(0);
    if (boxSize !== 0 && boxSize !== 1 && boxSize < 12) throw Error('invalid ftyp box');
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (!/^[a-z0-9 ._-]{4}$/.test(brand) || STILL_IMAGE_FTYP_BRANDS.has(brand)) {
      throw Error('unsupported ftyp brand');
    }
    if (brand === 'qt  ') return { mime: 'video/quicktime', format: 'mov' };
    return { mime: 'video/mp4', format: 'mp4' };
  }
  // WebM / MKV: EBML magic header 1A 45 DF A3.
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const probe = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1').toLowerCase();
    if (probe.includes('matroska')) return { mime: 'video/x-matroska', format: 'mkv' };
    return { mime: 'video/webm', format: 'webm' };
  }
  // AVI: RIFF....AVI
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'AVI ') {
    return { mime: 'video/x-msvideo', format: 'avi' };
  }
  throw Error('unsupported video');
}

export class Attachments {
 constructor(root){this.dir=path.join(root,'attachments');fs.mkdirSync(this.dir,{recursive:true,mode:0o700});}
 file(id){if(!/^[a-f0-9]{32}$/.test(id))throw Error('附件 ID 无效');return path.join(this.dir,id);}
 async upload(req,profile,options = {}){
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.kind !== undefined && opts.kind !== 'image' && opts.kind !== 'video') {
   throw Error('不支持的附件类型');
  }
  const kind = opts.kind === 'video' ? 'video' : 'image';
  const maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  const chunks=[];let size=0;
  for await(const c of req){size+=c.length;if(size>maxBytes)throw Error(kind==='video'?'单个视频不能超过 100 MiB':'单张图片不能超过 20 MiB');chunks.push(c);}
  if(!size)throw Error(kind==='video'?'视频为空':'图片为空');
  const data=Buffer.concat(chunks);
  const id=crypto.randomBytes(16).toString('hex'),file=this.file(id);
  fs.writeFileSync(file,data,{mode:0o600,flag:'wx'});
  try {
   let info;
   if (kind === 'video') {
    info = inspectVideo(data);
   } else {
    const script='from PIL import Image;import sys,json,warnings;warnings.simplefilter("error");im=Image.open(sys.argv[1]);assert im.format in ["PNG","JPEG","WEBP","GIF"],"unsupported image";assert im.width*im.height<=40000000,"too many pixels";d={"mime":Image.MIME[im.format],"width":im.width,"height":im.height};im.verify();print(json.dumps(d))';
    const {stdout}=await exec(process.env.SM75_PYTHON || 'python3',['-c',script,file],{timeout:15000,maxBuffer:4096});
    info=JSON.parse(stdout);
   }
   const meta={id,profile,kind,size,...info,created:Date.now()};
   fs.writeFileSync(file+'.json',JSON.stringify(meta),{mode:0o600,flag:'wx'});return meta;
  }catch {try{fs.unlinkSync(file);}catch{}throw Error(kind==='video'?'视频格式不支持，请使用 MP4/MOV/WebM/MKV/AVI（最大 100 MiB）':'图片无法解码或格式不支持，请使用 PNG/JPEG/WebP/GIF（最多 4000 万像素）');}
 }
 read(id,profile){const file=this.file(id),meta=JSON.parse(fs.readFileSync(file+'.json'));if(profile&&meta.profile!==profile)throw Error('附件不属于当前模型会话');return {meta,data:fs.readFileSync(file)};}
 readMeta(id,profile){const meta=JSON.parse(fs.readFileSync(this.file(id)+'.json'));if(profile&&meta.profile!==profile)throw Error('附件不属于当前模型会话');if(!fs.existsSync(this.file(id)))throw Error('附件不存在');return meta;}
 validate(messages,profile,limits = {}){
  const lim = limits && typeof limits === 'object' ? limits : {};
  const maxImages = clampInt(lim.maxImages, 64, 1, 128);
  const maxVideos = clampInt(lim.maxVideos, 2, 0, 8);
  const maxVideoFrames = clampInt(lim.videoMaxFrames, 32, 2, 128);
  const maxParts = maxImages + maxVideos + 16;
  if(!Array.isArray(messages)||messages.length>200)throw Error('无效会话');
  for(const m of messages){
   if(!m||typeof m!=='object'||!['user','assistant','system'].includes(m.role))throw Error('无效会话角色');
   if(typeof m.content==='string')continue;
   if(m.role!=='user'||!Array.isArray(m.content)||m.content.length>maxParts)throw Error('无效多模态消息');
   let imageCount = 0, videoCount = 0;
   for(const part of m.content){
    if(!part||typeof part!=='object')throw Error('无效多模态消息');
    if(part.type==='text'&&typeof part.text==='string')continue;
    if(part.type==='image'){
     if(typeof part.attachmentId!=='string')throw Error('无效图片消息');
     imageCount+=1;
     if(imageCount>maxImages)throw Error(`单条消息图片数量超过上限 (${maxImages})`);
     if(attachmentKind(this.readMeta(part.attachmentId,profile))!=='image')throw Error('无效图片消息');
     continue;
    }
    if(part.type==='video'){
     const videoId=typeof part.id==='string'?part.id:(typeof part.attachmentId==='string'?part.attachmentId:null);
     if(!videoId)throw Error('无效视频消息');
     videoCount+=1;
     if(videoCount>maxVideos)throw Error(maxVideos===0?'当前模型不支持视频输入':`单条消息视频数量超过上限 (${maxVideos})`);
     if(attachmentKind(this.readMeta(videoId,profile))!=='video')throw Error('无效视频消息');
     continue;
    }
    if(part.type==='video_frames'){
     if(!Array.isArray(part.frames)||part.frames.length<1||part.frames.length>maxVideoFrames)throw Error(`视频帧数量超出范围 (1–${maxVideoFrames})`);
     if(part.fps!==undefined&&(typeof part.fps!=='number'||!Number.isFinite(part.fps)||part.fps<=0||part.fps>60))throw Error('视频帧率参数无效');
     videoCount+=1;
     if(videoCount>maxVideos)throw Error(maxVideos===0?'当前模型不支持视频输入':`单条消息视频数量超过上限 (${maxVideos})`);
     for(const frameId of part.frames){
      if(typeof frameId!=='string')throw Error('无效视频帧消息');
      if(attachmentKind(this.readMeta(frameId,profile))!=='image')throw Error('无效视频帧消息');
     }
     continue;
    }
    throw Error('无效多模态消息');
   }
  }
 }
 expand(messages,profile,allowImage,allowVideo = false,limits = {}){
  this.validate(messages,profile,limits);
  return messages.map(m=>typeof m.content==='string'?m:{...m,content:m.content.map(part=>{
   if(part.type==='text')return part;
   if(part.type==='image'){
    if(!allowImage)throw Error('当前模型未启用图片输入');
    const {meta,data}=this.read(part.attachmentId,profile);
    return {type:'image_url',image_url:{url:`data:${meta.mime};base64,${data.toString('base64')}`}};
   }
   if(part.type==='video'){
    if(!allowVideo)throw Error('当前模型未启用视频输入');
    const videoId=typeof part.id==='string'?part.id:part.attachmentId;
    const {meta,data}=this.read(videoId,profile);
    return {type:'video_url',video_url:{url:`data:${meta.mime};base64,${data.toString('base64')}`}};
   }
   if(part.type==='video_frames'){
    if(!allowVideo)throw Error('当前模型未启用视频输入');
    const frames=part.frames.map(frameId=>{
     const {meta,data}=this.read(frameId,profile);
     return `data:${meta.mime};base64,${data.toString('base64')}`;
    });
    return {type:'video',video:frames,...(part.fps!==undefined?{fps:part.fps}:{})};
   }
   throw Error('无效多模态消息');
  })});
 }
}

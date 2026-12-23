import http from 'node:http';

import fs from 'node:fs/promises';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import admin from './api/admin/stores.js';
import publicList from './api/stores.js';
import {send} from './api/_lib/common.js';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const types={'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.webmanifest':'application/manifest+json','.txt':'text/plain'};
const origin='https://map.kakumi.mn';
const server=http.createServer(async(req,res)=>{
 try {
  const path=req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cache-Control','no-store');
  const block=()=>send(res,403,{error:'Хүсэлтийг үндсэн сайтаас илгээнэ үү.'});
  if(path==='/api/stores') return await publicList(req,res);
  res.setHeader('Referrer-Policy','no-referrer');
  const api=path==='/api/admin/stores';
  if(api || ['/admin','/admin/','/admin.html'].includes(path)){
    if(api){
      if(req.method==='POST'){
        if(req.headers.origin!==origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return block();
        let size=0;const chunks=[];
        for await(const part of req){size+=part.length;if(size>8192)return send(res,413,{error:'Хэмжээ хэтэрсэн.'});chunks.push(part);}
        req.body=Buffer.concat(chunks).toString('utf8');
      }
      return await admin(req,res);
    }
  } else if(!['/','/index.html','/manifest.webmanifest'].includes(path) && !/^\/(assets|data)\/[\w.\/-]+$/.test(path)) return send(res,404,{});
  if(!['GET','HEAD'].includes(req.method))return send(res,405,{});
  const file=path==='/'?'index.html':path.startsWith('/admin')?'admin.html':path.slice(1);
  if(file.includes('..')||!Object.hasOwn(types,extname(file))) return send(res,404,{});
  const data=await fs.readFile(file);
  res.setHeader('Content-Type',types[extname(file)]);
  res.end(data);
 }catch(e){send(res,e.code==='ENOENT'?404:500,{});}
});
server.listen(Number(process.env.PORT||3187),'127.0.0.1');
export default server;

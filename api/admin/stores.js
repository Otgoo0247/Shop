import {readStoreInput,readJson,send} from '../_lib/common.js';
import {listStores,saveStore} from '../_lib/store.js';
import {locate} from '../_lib/geo.js';
export default async function handler(req,res) {
  if(!['GET','POST'].includes(req.method)) return send(res,405,{error:'Зөвхөн шинэ бүртгэл нэмнэ.'});
  try {

    if(req.method==='GET') return send(res,200,{stores:await listStores()});
    const {errors,value}=readStoreInput(await readJson(req));
    if(errors.length) return send(res,400,{error:errors.join(' ')});
    const store={...value,...locate(value.lon,value.lat),created_at:new Date().toISOString()};
    await saveStore(store);
    send(res,201,{store});
  } catch {send(res,500,{error:'Өгөгдлийн сангийн холболтыг шалгана уу.'});}
}
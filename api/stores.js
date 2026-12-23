import {listStores} from './_lib/store.js';
import {send} from './_lib/common.js';
export default function handler(req,res){
 if(req.method!=='GET')return send(res,405,{});
 send(res,200,{stores:listStores()});
}

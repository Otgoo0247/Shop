import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const dir=join(homedir(),'.kakumi-shop');
mkdirSync(dir,{recursive:true,mode:0o700});
const db=new DatabaseSync(join(dir,'shop.sqlite'));
db.exec(`PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS shops(id INTEGER PRIMARY KEY AUTOINCREMENT,record TEXT NOT NULL);
`);
export function listStores(){
 return db.prepare('SELECT id,record FROM shops ORDER BY id DESC').all().map(r=>({...JSON.parse(r.record),id:r.id+100000}));
}
export function saveStore(store){
 store.id=100000+Number(db.prepare('INSERT INTO shops(record) VALUES(?)').run(JSON.stringify(store)).lastInsertRowid);
}
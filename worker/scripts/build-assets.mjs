import {copyFileSync,cpSync,mkdirSync,writeFileSync} from 'node:fs';

const mode = process.argv[2];
if (!['test','production'].includes(mode)) throw new Error('Build mode must be test or production');
const root = new URL('../../',import.meta.url);
const assets = new URL('worker/.wrangler/event-'+mode+'-assets/',root);
mkdirSync(assets,{recursive:true});
for (const dir of ['assets','heart-village']) cpSync(new URL(dir+'/',root),new URL(dir+'/',assets),{recursive:true});
for (const file of ['booking.mjs','catalogue.mjs','availability.mjs','poster.jpg','hineni.jpg','alpalette.jpg']) {
  copyFileSync(new URL(file,root),new URL(file,assets));
}
for (const file of ['event-admin.html','event-admin.js','admin.css']) {
  copyFileSync(new URL('worker/admin/'+file,root),new URL(file,assets));
}
if (mode==='test') {
  writeFileSync(new URL('config.mjs',assets),'export const apiOrigin = location.origin;\nexport const onlineBookingEnabled = true;\n');
} else {
  writeFileSync(new URL('config.mjs',assets),'export const apiOrigin = "";\nexport const onlineBookingEnabled = false;\n');
}

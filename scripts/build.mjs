import {readFile,writeFile,mkdir,cp,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const read=p=>readFile(p,'utf8');
const assets={};
for(const name of ['styles.css','views.js','app.js'])assets['/'+name]=await read('ui/'+name);
const bankValidation=await read('shared/quiz-bank.js');
assets['/quiz-import.js']=bankValidation+'\n'+await read('ui/quiz-import.js');
const notices=await Promise.all(['read-excel-file','fflate','saxen','worker-f'].map(async name=>
  '/* '+name+'\n'+(await read('node_modules/'+name+'/LICENSE')).replaceAll('*/','* /')+'\n*/'));
assets['/read-excel-file.js']=notices.join('\n')+'\n'+await read('node_modules/read-excel-file/bundle/read-excel-file.min.js');
const template=(await readFile('ui/studio-rush-template.xlsx')).toString('base64');
const font = (await readFile('ui/fonts/inter-latin.woff2')).toString('base64');
assets['/styles.css'] = assets['/styles.css'].replace('url("fonts/inter-latin.woff2")', 'url("data:font/woff2;base64,' + font + '")');
const pieces=['const ASSETS='+JSON.stringify(assets)+';','const BRAND='+JSON.stringify((await readFile('ui/brand.png')).toString('base64'))+';','const QUESTIONS='+JSON.stringify(JSON.parse(await read('worker/questions.json')))+';'];
const qrFiles=[];
pieces.push(bankValidation,'const QUIZ_TEMPLATE='+JSON.stringify(template)+';');
for(const file of (await readdir('vendor/qr')).filter(x=>x.endsWith('.js'))){
 qrFiles.push(JSON.stringify(file.slice(0,-3))+':function(module,require){'+await read('vendor/qr/'+file)+'\n}');
}
pieces.push('const qrFactories={'+qrFiles.join(',')+'},qrCache={}; function qrModule(name){name=name.replace(/^\\.\\//,"");if(!qrCache[name]){const m={exports:{}};qrFactories[name](m,qrModule);qrCache[name]=m.exports;}return qrCache[name];}');
for(const name of ['core','state','index'])pieces.push(await read('worker/'+name+'.js'));
await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js',pieces.join('\n'));
await cp('.openai/hosting.json','dist/.openai/hosting.json');await cp('drizzle','dist/drizzle',{recursive:true});


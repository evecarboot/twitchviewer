// Offline OCR memory soak using deterministic synthetic PNGs. It never captures
// the screen, reads the live wall, touches the live database/status/config, or
// uses network services. Run from intelligence/ with:
//   node --expose-gc scripts/memory-soak.mjs --iterations=24
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { OcrEngine } from '../src/ocr.mjs';
import { memoryUsageMiB } from '../src/memory.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((x) => {
  const m = x.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [];
}));
const iterations = Math.max(1, Math.min(500, Number(args.iterations || 24)));
const recycleEvery = Math.max(0, Math.min(100, Number(args['recycle-every'] || 0)));
const tessdata = process.env.INTEL_TESSDATA || 'D:/TwitchViewerIntelligence/tessdata';

const FONT = {
A:['01110','10001','10001','11111','10001','10001','10001'],B:['11110','10001','10001','11110','10001','10001','11110'],C:['01111','10000','10000','10000','10000','10000','01111'],D:['11110','10001','10001','10001','10001','10001','11110'],E:['11111','10000','10000','11110','10000','10000','11111'],F:['11111','10000','10000','11110','10000','10000','10000'],G:['01111','10000','10000','10111','10001','10001','01111'],H:['10001','10001','10001','11111','10001','10001','10001'],I:['11111','00100','00100','00100','00100','00100','11111'],J:['00111','00010','00010','00010','10010','10010','01100'],K:['10001','10010','10100','11000','10100','10010','10001'],L:['10000','10000','10000','10000','10000','10000','11111'],M:['10001','11011','10101','10101','10001','10001','10001'],N:['10001','11001','10101','10011','10001','10001','10001'],O:['01110','10001','10001','10001','10001','10001','01110'],P:['11110','10001','10001','11110','10000','10000','10000'],Q:['01110','10001','10001','10001','10101','10010','01101'],R:['11110','10001','10001','11110','10100','10010','10001'],S:['01111','10000','10000','01110','00001','00001','11110'],T:['11111','00100','00100','00100','00100','00100','00100'],U:['10001','10001','10001','10001','10001','10001','01110'],V:['10001','10001','10001','10001','10001','01010','00100'],W:['10001','10001','10001','10101','10101','10101','01010'],X:['10001','10001','01010','00100','01010','10001','10001'],Y:['10001','10001','01010','00100','00100','00100','00100'],Z:['11111','00001','00010','00100','01000','10000','11111'],
0:['01110','10001','10011','10101','11001','10001','01110'],1:['00100','01100','00100','00100','00100','00100','01110'],2:['01110','10001','00001','00010','00100','01000','11111'],3:['11110','00001','00001','01110','00001','00001','11110'],4:['00010','00110','01010','10010','11111','00010','00010'],5:['11111','10000','11110','00001','00001','10001','01110'],6:['01110','10000','10000','11110','10001','10001','01110'],7:['11111','00001','00010','00100','01000','01000','01000'],8:['01110','10001','10001','01110','10001','10001','01110'],9:['01110','10001','10001','01111','00001','00001','01110'],
' ':['00000','00000','00000','00000','00000','00000','00000'],'%':['11001','11010','00010','00100','01000','01011','10011'],'.':['00000','00000','00000','00000','00000','01100','01100'],'-':['00000','00000','00000','11111','00000','00000','00000']
};

let crcTable=null;
function crc32(buf){
 if(!crcTable){crcTable=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0})}
 let c=0xffffffff;for(const b of buf)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;
}
function chunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const td=Buffer.concat([Buffer.from(type),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(td));return Buffer.concat([len,td,crc])}
function drawText(px,width,height,text,x0,y0,scale){
 let x=x0;
 for(const ch of text.toUpperCase()){
  const glyph=FONT[ch]||FONT[' '];
  for(let y=0;y<7;y++)for(let gx=0;gx<5;gx++)if(glyph[y][gx]==='1')for(let sy=0;sy<scale;sy++)for(let sx=0;sx<scale;sx++){
   const xx=x+gx*scale+sx,yy=y0+y*scale+sy;if(xx>=0&&xx<width&&yy>=0&&yy<height)px[yy*width+xx]=20;
  }
  x+=6*scale;
 }
}
function pngFor(text,width=960,height=270){
 const px=Buffer.alloc(width*height,255);
 // banner-like dark lower band with white text inverted by drawing dark text
 // on light inner strip; OCR workload comes from real pixels/layout, not a
 // trivial tiny image.
 for(let y=150;y<250;y++)for(let x=0;x<width;x++)px[y*width+x]=230;
 drawText(px,width,height,text,35,175,5);
 const raw=Buffer.alloc((width+1)*height);
 for(let y=0;y<height;y++){raw[y*(width+1)]=0;px.copy(raw,y*(width+1)+1,y*width,(y+1)*width)}
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=0;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw,{level:6})),chunk('IEND',Buffer.alloc(0))]);
}
function usage(){if(global.gc)global.gc();return memoryUsageMiB()}
function mib(x){return Number(x.toFixed(1))}

const texts=[
 'BREAKING NEWS OIL PRICES FALL 5 PERCENT AFTER DEMAND SHOCK',
 'FEDERAL RESERVE HOLDS INTEREST RATES STEADY AT LATEST MEETING',
 'UK INFLATION DATA DUE AS GOVERNMENT BONDS MOVE IN LONDON',
 'MAJOR REFINERY SHUTDOWN HALTS FUEL OUTPUT AFTER FIRE'
];
const images=texts.map((text) => pngFor(text));
if(!fs.existsSync(path.join(tessdata,'eng.traineddata'))&&!fs.existsSync(path.join(tessdata,'eng.traineddata.gz'))){
 console.error(JSON.stringify({ok:false,error:'tessdata missing',tessdata}));process.exit(2);
}
const startedAt=new Date().toISOString();
const baseline=usage();
const ocr=new OcrEngine({ocr:{lang:'eng',langPath:tessdata}});
await ocr.init();
const afterInit=usage();
const samples=[];let recognized=0,failed=0,recycles=0;
for(let i=0;i<iterations;i++){
 const res=await ocr.recognize(images[i%images.length]);
 if(res)recognized++;else failed++;
 if(recycleEvery&&(i+1)%recycleEvery===0){
  for(let j=0;j<20&&!ocr.idle();j++)await new Promise(r=>setImmediate(r));
  const rr=await ocr.recycleIfIdle('soak-schedule');if(rr.recycled)recycles++;
 }
 const u=usage();samples.push({iteration:i+1,...u});
}
const beforeTerminate=usage();
await ocr.terminate();
await new Promise(r=>setTimeout(r,250));
const afterTerminate=usage();
const rssValues=samples.map(x=>x.rss);
const peak=Math.max(afterInit.rss,...rssValues,beforeTerminate.rss);
const xm=samples.reduce((a,x)=>a+x.iteration,0)/Math.max(samples.length,1);
const ym=samples.reduce((a,x)=>a+x.rss,0)/Math.max(samples.length,1);
let regressionNumerator=0,regressionDenominator=0;
for(const x of samples){regressionNumerator+=(x.iteration-xm)*(x.rss-ym);regressionDenominator+=(x.iteration-xm)**2}
const rssSlopeMiBPerIteration=regressionDenominator?+(regressionNumerator/regressionDenominator).toFixed(4):null;
const report={
 ok:failed===0,startedAt,finishedAt:new Date().toISOString(),iterations,recognized,failed,recycles,
 imageBytes:images[0].length,baseline,afterInit,beforeTerminate,afterTerminate,
 peakRssMiB:mib(peak),rssSlopeMiBPerIteration,deltaBaselineToFinalMiB:mib(afterTerminate.rss-baseline.rss),
 deltaInitToFinalMiB:mib(afterTerminate.rss-afterInit.rss),
 heapDeltaInitToFinalMiB:mib(afterTerminate.heapUsed-afterInit.heapUsed),
 externalDeltaInitToFinalMiB:mib(afterTerminate.external-afterInit.external),
 arrayBuffersDeltaInitToFinalMiB:mib(afterTerminate.arrayBuffers-afterInit.arrayBuffers),
 ocrStats:ocr.stats,samples
};
console.log(JSON.stringify(report,null,2));

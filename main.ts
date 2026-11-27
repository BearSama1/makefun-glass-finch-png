import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync, constants } from 'node:zlib';

const sig = Buffer.from([137,80,78,71,13,10,26,10]);
const crcTable = new Uint32Array(256);
for (let n=0;n<256;n++) {
 let c=n;
 for(let k=0;k<8;k++) c=(c>>>1)^((c&1)?0xedb88320:0);
 crcTable[n]=c;
}
function chunk(name, bytes=Buffer.alloc(0)) {
 const c=Buffer.allocUnsafe(12+bytes.length);
 c.writeUInt32BE(bytes.length,0); c.write(name,4,4,'ascii'); bytes.copy(c,8);
 let crc=-1;
 for(let i=4;i<c.length-4;i++) crc=crcTable[(crc^c[i])&255]^(crc>>>8);
 c.writeUInt32BE((~crc)>>>0,c.length-4); return c;
}
function decode(png) {
 if (!png.subarray(0,8).equals(sig)) throw Error('PNG signature');
 const w=png.readUInt32BE(16), h=png.readUInt32BE(20);
 if(w!==1280||h!==720||png[24]!==8||png[25]!==6||png[28]!==0) throw Error('Unsupported source');
 const data=[];
 for(let p=8;p+12<=png.length;){
  const l=png.readUInt32BE(p), t=png.toString('ascii',p+4,p+8);
  if(p+l+12>png.length)throw Error('Bad chunk');
  if(t==='IDAT')data.push(png.subarray(p+8,p+8+l));
  p+=l+12;
 }
 const stride=w*4, raw=inflateSync(Buffer.concat(data),{maxOutputLength:(stride+1)*h});
 if(raw.length!==(stride+1)*h)throw Error('Bad source length');
 const pixel=Buffer.allocUnsafe(stride*h);
 for(let y=0;y<h;y++){
  const p=y*(stride+1);
  if(raw[p]!==0)throw Error('Unexpected input filter');
  raw.copy(pixel,y*stride,p+1,p+1+stride);
 }
 return {w,h,pixel};
}
function paeth(a,b,c) {
 const p=a+b-c, pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}
function preprocess(rgba) {
 let opaque=true, grey=true;
 let palette=new Map();
 for(let i=0;i<rgba.length;i+=4){
  const r=rgba[i],g=rgba[i+1],b=rgba[i+2],a=rgba[i+3];
  if(a!==255)opaque=false;
  if(r!==g||g!==b)grey=false;
  if(palette){
   const k=rgba.readUInt32BE(i);
   palette.set(k,(palette.get(k)??0)+1);
   if(palette.size>256)palette=null;
  }
 }
 const shapes=[];
 for(const type of [...new Set([grey?(opaque?0:4):(opaque?2:6),6])]) {
  const channels=[1,0,3,0,2,0,4][type];
  if(type===6){shapes.push({type,channels,raw:rgba});continue;}
  const raw=Buffer.allocUnsafe(rgba.length/4*channels);
  for(let i=0,j=0;i<rgba.length;i+=4){
   raw[j++]=rgba[i];
   if(type===2){raw[j++]=rgba[i+1];raw[j++]=rgba[i+2];}
   if(type===4)raw[j++]=rgba[i+3];
  }
  shapes.push({type,channels,raw});
 }
 if(palette) {
  const original=[...palette.keys()];
  const permutations=[original,[...original].sort((a,b)=>palette.get(b)-palette.get(a)||a-b),[...original].sort((a,b)=>a-b),[...original].sort((a,b)=> (a&255)-(b&255)||a-b)];
  const seen=new Set();
  for(const keys of permutations) {
   const pk=keys.join(',');
   if(seen.has(pk))continue;
   seen.add(pk);
   const table=Buffer.alloc(keys.length*3), alpha=Buffer.alloc(keys.length), map=new Map();
   let last=-1;
   for(let j=0;j<keys.length;j++){
    const k=keys[j]; map.set(k,j);
    table[j*3]=k>>>24;table[j*3+1]=k>>>16;table[j*3+2]=k>>>8;alpha[j]=k&255;
    if(alpha[j]!==255)last=j;
   }
   const raw=Buffer.allocUnsafe(rgba.length>>>2);
   for(let i=0;i<raw.length;i++)raw[i]=map.get(rgba.readUInt32BE(i*4));
   shapes.push({type:3,channels:1,raw,table,alpha:last>=0?alpha.subarray(0,last+1):null});
  }
 }
 return shapes;
}
function filters(raw,width,height,bpp) {
 const n=width*bpp, stride=n+1;
 const encoded=Array.from({length:8},()=>Buffer.allocUnsafe(height*stride));
 for(let y=0;y<height;y++){
  const s=y*n,d=y*stride;
  let bestA=0,bestB=0,bestC=0;
  let minA=Infinity,minB=Infinity,minC=Infinity;
  const abs=[0,0,0,0,0], zeros=[0,0,0,0,0], lengths=[0,0,0,0,0], last=[-1,-1,-1,-1,-1];
  for(let k=0;k<5;k++)encoded[k][d]=k;
  for(let x=0;x<n;x++){
   const v=raw[s+x],a=x>=bpp?raw[s+x-bpp]:0,b=y?raw[s+x-n]:0,c=y&&x>=bpp?raw[s+x-n-bpp]:0;
   const f0=v,f1=(v-a)&255,f2=(v-b)&255,f3=(v-((a+b)>>>1))&255,f4=(v-paeth(a,b,c))&255;
   const fs=[f0,f1,f2,f3,f4];
   for(let k=0;k<5;k++){
    const v=fs[k];encoded[k][d+x+1]=v;
    abs[k]+=Math.min(v,256-v); if(!v)zeros[k]++;
    if(v!==last[k])lengths[k]++;last[k]=v;
   }
  }
  for(let k=0;k<5;k++){
   const a=abs[k],b=(n-zeros[k])*5+lengths[k]*4+abs[k]/80,c=abs[k]/20+lengths[k]*9;
   if(a<minA){minA=a;bestA=k;}
   if(b<minB){minB=b;bestB=k;}
   if(c<minC){minC=c;bestC=k;}
  }
  for(const [i,k] of [[5,bestA],[6,bestB],[7,bestC]])encoded[k].copy(encoded[i],d,d,d+stride);
 }
 return encoded;
}
function pngBytes(w,h,shape,z) {
 const hdr=Buffer.alloc(13);hdr.writeUInt32BE(w);hdr.writeUInt32BE(h,4);hdr[8]=8;hdr[9]=shape.type;
 const out=[sig,chunk('IHDR',hdr)];
 if(shape.table)out.push(chunk('PLTE',shape.table));
 if(shape.alpha)out.push(chunk('tRNS',shape.alpha));
 out.push(chunk('IDAT',z),chunk('IEND'));
 return Buffer.concat(out);
}
function squeeze({w,h,pixel}){
 let best=null;
 const shapes=preprocess(pixel);
 for(const s of shapes){
  const cost=57+(s.table?12+s.table.length:0)+(s.alpha?12+s.alpha.length:0);
  function keep(z){
   if(!best||z.length+cost<best.length)best=pngBytes(w,h,s,z);
  }
  const fs=filters(s.raw,w,h,s.channels);
  if (s.type===6 && s!==shapes[0]){
   keep(deflateSync(fs[4],{level:9}));
   continue;
  }
  const cheap=fs.map((f,i)=>[i,deflateSync(f,{level:5}).length]).sort((a,b)=>a[1]-b[1]||a[0]-b[0]);
  const chosen=[...new Set([...cheap.slice(0,4).map(x=>x[0]),4])];
  const expensive=[];
  for(const i of chosen){
   const z=deflateSync(fs[i],{level:9,memLevel:8});
   expensive.push([i,z.length]);
   keep(z);
  }
  expensive.sort((a,b)=>a[1]-b[1]||a[0]-b[0]);
  for(const [i] of expensive.slice(0,2)){
   for(const [strategy,memLevel] of [[constants.Z_DEFAULT_STRATEGY,9],[constants.Z_FILTERED,9],[constants.Z_FILTERED,8]]){
    keep(deflateSync(fs[i],{level:9,memLevel,strategy}));
   }
  }
 }
 return best;
}
const input=process.env.MAKEFUN_INPUT_DIR??'/input', output=process.env.MAKEFUN_OUTPUT_DIR??'/output';
for(const id of readdirSync(input).sort()){
 if(!/^i\d{3}$/.test(id))continue;
 const out=join(output,id);mkdirSync(out,{recursive:true});
 writeFileSync(join(out,'image.png'),squeeze(decode(readFileSync(join(input,id,'image.png')))));
}

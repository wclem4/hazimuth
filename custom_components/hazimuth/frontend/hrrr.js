// Decode just the operational CONUS HRRR 1 km REFD field, in a worker.
// Reject other grids, variables and packings. Never guess a changed format.
// https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/grib2_temp5-3.shtml
// https://www.nco.ncep.noaa.gov/pmb/docs/grib2/grib2_doc/grib2_temp7-3.shtml
const nx=1799, ny=1059, cells=nx*ny;
function check(ok) {
  if (!ok) throw Error("Unsupported HRRR field");
}

export function reflectivity(buffer,run,time) {
  const b=new Uint8Array(buffer), view=new DataView(buffer);
  const u16=i=>view.getUint16(i), u32=i=>view.getUint32(i);
  check(u32(0)===0x47524942 && b[6]===0 && b[7]===2 && u32(8)===0 &&
    u32(12)===b.length && u32(b.length-4)===0x37373737);
  let at=16;
  function section(num,length) {
    const i=at;
    check(u32(i)===length && b[i+4]===num);
    at+=length;
    return i;
  }
  const id=section(1,21);
  check(u16(id+5)===7 && Date.UTC(u16(id+12),b[id+14]-1,b[id+15],b[id+16],b[id+17],b[id+18])===run);
  const grid=section(3,81);
  check(u32(grid+6)===cells && u16(grid+12)===30 && b[grid+14]===6 &&
    u32(grid+30)===nx && u32(grid+34)===ny && u32(grid+38)===21138123 &&
    u32(grid+42)===237280472 && u32(grid+47)===38500000 && u32(grid+51)===262500000 &&
    u32(grid+55)===3000000 && u32(grid+59)===3000000 && u16(grid+63)===64 &&
    u32(grid+65)===38500000 && u32(grid+69)===38500000);
  const product=section(4,34);
  check(u16(product+7)===0 && b[product+9]===16 && b[product+10]===195 &&
    b[product+17]===0 && run+u32(product+18)*60000===time &&
    u16(product+22)===0x6700 && u32(product+24)===1000);
  const p=section(5,49);
  check(u32(p+5)===cells && u16(p+9)===3 && b[p+21]===1 && b[p+22]===0 &&
    u16(p+17)===0 && b[p+48]===2);
  check(b[section(6,6)+5]===255); // no missing-value bitmap
  const end=b.length-4;
  const data=section(7,end-at)+5;
  const order=b[p+47], groups=u32(p+31);
  check((order===1 || order===2) && groups>0 && groups<=cells && data+2*(order+1)<=end);
  const signed=n=>n&0x8000?-(n&0x7fff):n;
  const base=view.getFloat32(p+11), scale=2**signed(u16(p+15));
  check(base===-10 && scale>=1/256 && scale<=1);
  const minimum=signed(u16(data+order*2));
  let bit=(data+2*(order+1))*8;
  function read(width) {
    const i=bit>>>3, shift=24-(bit&7)-width;
    bit+=width;
    return ((b[i]<<16 | b[i+1]<<8 | b[i+2])>>>shift)&((1<<width)-1);
  }
  // Group descriptors are byte-aligned. The residuals below share one bit stream.
  function descriptors(width) {
    check(width<=16 && bit+groups*width<=end*8);
    const values=new Uint16Array(groups);
    if (width) for (let i=0;i<groups;i++) values[i]=read(width);
    bit=(bit+7)&~7;
    return values;
  }
  const refs=descriptors(b[p+19]), widths=descriptors(b[p+36]), lengths=descriptors(b[p+46]);
  const indices=new Uint8Array(cells);
  let k=0, value=0, previous=0;
  for (let g=0;g<groups;g++) {
    const count=g===groups-1?u32(p+42):u32(p+37)+lengths[g]*b[p+41];
    const width=widths[g]+b[p+35], ref=refs[g]+minimum;
    check(width<=16 && count>0 && k+count<=cells && bit+count*width<=end*8);
    for (let j=0;j<count;j++,k++) {
      const delta=ref+(width?read(width):0);
      const next=k<order ? u16(data+2*k) : delta+value+(order===2?value-previous:0);
      previous=value;
      value=next;
      // HRRR's -10 dBZ floor represents no return. Use the same half-dBZ
      // indices as the image feed for all other pixels.
      const dbz=base+value*scale;
      if (value<0 || dbz>110) throw Error("Invalid HRRR reflectivity");
      if (value) indices[k]=Math.min(255,Math.round(65+2*dbz));
    }
  }
  check(k===cells && Math.ceil(bit/8)===end);
  return indices;
}

// NOAA's 3 km tangent Lambert grid on a sphere. Project pixel centers from
// the same geographic grid used by the IEM images. Sample the nearest cell.
// https://www.emc.ncep.noaa.gov/mmb/namgrids/hrrrspecs.html
export function project(field,grid,colors) {
  const {width,height,box:[south,west,north,east]}=grid;
  const rad=Math.PI/180, lat=38.5*rad, n=Math.sin(lat);
  const tangent=deg=>Math.tan(Math.PI/4+deg*rad/2);
  const rho=deg=>6371229/3000*Math.cos(lat)/n*(tangent(38.5)/tangent(deg))**n;
  const angle=lon=>(lon+97.5)*rad*n;
  const first=angle(-122.719528), x0=rho(21.138123)*Math.sin(first), y0=rho(21.138123)*Math.cos(first);
  const sin=new Float64Array(width), cos=new Float64Array(width);
  for (let x=0;x<width;x++) {
    const a=angle(west+(x+.5)*(east-west)/width);
    sin[x]=Math.sin(a);
    cos[x]=Math.cos(a);
  }
  // Row and column factors avoid a persistent 16 MB reprojection table.
  const pixels=new Uint32Array(width*height);
  for (let y=0;y<height;y++) {
    const r=rho(north-(y+.5)*(north-south)/height);
    for (let x=0;x<width;x++) {
      const i=Math.round(r*sin[x]-x0), j=Math.round(y0-r*cos[x]);
      if (i>=0 && i<nx && j>=0 && j<ny) pixels[y*width+x]=colors[field[j*nx+i]];
    }
  }
  return pixels;
}

if (typeof WorkerGlobalScope!=="undefined" && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage=async({data:{buffer,grid,time,palette}})=>{
    try {
      const colors=new Uint8ClampedArray(256*4);
      for (let i=1;i<256;i++) {
        colors.set(palette.subarray(3*i,3*i+3),4*i);
        colors[4*i+3]=255;
      }
      const field=reflectivity(buffer,grid.run,time);
      const pixels=project(field,grid,new Uint32Array(colors.buffer));
      const image=await createImageBitmap(new ImageData(new Uint8ClampedArray(pixels.buffer),grid.width,grid.height));
      globalThis.postMessage(image,[image]);
    } catch {
      globalThis.postMessage(null);
    }
  };
}

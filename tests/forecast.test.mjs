import test from "node:test";
import assert from "node:assert/strict";
import {crc32, deflateSync} from "node:zlib";
import {forecastGrid, world} from "../custom_components/hazimuth/frontend/model.js";
import {forecastSteps, forecastTimes, forecastURL, transparentForecast, radarLegend} from "../custom_components/hazimuth/frontend/feeds.js";
import {latestRun, ranges, downloadField} from "../custom_components/hazimuth/frontend/noaa.js";
import {reflectivity, project} from "../custom_components/hazimuth/frontend/hrrr.js";

test("HRRR forecast is pinned to one cycle, including across UTC midnight",()=>{
  const now=Date.parse("2026-11-17T23:50:00Z");
  const meta={model_init_utc:"2026-11-17T22:00:00Z",forecast_minute:1080,
    model_forecast_utc:"2026-11-18T16:00:00Z"};
  const {run,times}=forecastTimes(meta,now);
  assert.equal(times.length,12);
  assert.equal(times[0],Date.parse("2026-11-18T00:00:00Z"));
  assert.equal(times.at(-1),Date.parse("2026-11-18T02:45:00Z"));
  assert.match(forecastURL(times[0],run),/2026\/11\/17\/GIS\/hrrr\/22\/refd_0120.png$/);
  assert.throws(()=>forecastTimes(meta,now+6*3600000));
  assert.throws(()=>forecastTimes({...meta,forecast_minute:30},now));
  assert.throws(()=>forecastURL(run-900000,run));
  const grid=forecastGrid(run);
  const [x,y]=world(-126,50);
  assert.ok(Math.abs(grid.left+grid.dx/2-x)<1e-7);
  assert.ok(Math.abs(grid.top+grid.dy/2-y)<1e-7);
  assert.notEqual(grid.name,forecastGrid(run+3600000).name);
});

test("a forecast with an unknown image format fails closed",async()=>{
  await assert.rejects(transparentForecast(new Blob(["unavailable"])));
  await assert.rejects(transparentForecast(new Blob([new Uint8Array(300)])));
});

test("forecast palette matches NOAA half-dBZ colors without changing any image indices",async()=>{
  function chunk(name,bytes) {
    const part=Buffer.alloc(12+bytes.length);
    part.writeUInt32BE(bytes.length);
    part.write(name,4);
    part.set(bytes,8);
    part.writeUInt32BE(crc32(part.subarray(4,-4)),part.length-4);
    return part;
  }
  // One row covering all 256 IEM indices, including the no-echo pixel.
  const signature=Buffer.from("89504e470d0a1a0a","hex");
  const header=chunk("IHDR",Buffer.from("00000100000000010803000000","hex"));
  const palette=chunk("PLTE",Buffer.alloc(768));
  const image=chunk("IDAT",deflateSync(Uint8Array.from({length:257},(_,i)=>i?i-1:0)));
  const end=chunk("IEND",Buffer.alloc(0));
  for (const transparency of [Buffer.alloc(0),chunk("tRNS",Buffer.from([0,255]))]) {
    const source=new Blob([signature,header,palette,transparency,image,end]);
    const converted=await transparentForecast(source);
    assert.equal(converted.type,"image/png");
    const png=Buffer.from(await converted.arrayBuffer());
    assert.deepEqual(png.subarray(0,33),Buffer.concat([signature,header]));
    const chunks=[];
    for (let i=8;i<png.length;) {
      const length=png.readUInt32BE(i);
      const type=png.toString("ascii",i+4,i+8);
      assert.equal(png.readUInt32BE(i+8+length),crc32(png.subarray(i+4,i+8+length)),type);
      chunks.push(type);
      i+=12+length;
    }
    assert.deepEqual(chunks,["IHDR","PLTE","tRNS","IDAT","IEND"]);
    assert.deepEqual(png.subarray(813),Buffer.concat([chunk("tRNS",Buffer.of(0)),image,end]));
    // Reference pairs from concurrent RIDGE II BREF_QCD and MRMS scans.
    for (const [dbz,rgb] of [[-10,"d2d4b4"],[0,"949bb5"],[10,"435e9f"],[16.5,"5ab9c1"],
      [20,"52d6a2"],[26.5,"0dbf13"],[29.5,"0b9010"],[35,"095e09"],[40,"ffe200"],
      [45,"ffb100"],[49,"ff2300"],[49.5,"ff1200"],[50,"ff0000"],[55,"b10000"],
      [59.5,"f7e6e6"],[60.5,"fff1ff"],[68.5,"c523fd"]]) {
      const start=41+3*(65+dbz*2);
      assert.equal(png.toString("hex",start,start+3),rgb,dbz+" dBZ");
      if (dbz>=0 && dbz%5===0) assert.ok(radarLegend.includes("#"+rgb));
    }
  }
});

function inventory(date,hour) {
  const rows=[];
  for (let i=0;i<4;i++) {
    const step=60*(hour-1)+(i+1)*15;
    rows.push((2*i+1)+":"+(i*1000)+":d="+date+":REFD:1000 m above ground:"+step+" min fcst:",
      (2*i+2)+":"+(i*1000+500)+":d="+date+":REFD:4000 m above ground:"+step+" min fcst:");
  }
  return rows.join("\n");
}

test("use the newest complete NOAA cycle without mixing runs at UTC midnight",async t=>{
  const now=Date.UTC(2026,5,2,0,48), times=forecastSteps(now);
  const signal=new AbortController().signal;
  let partial=true;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const u=new URL(url);
    assert.equal(u.origin,"https://noaa-hrrr-bdp-pds.s3.amazonaws.com");
    assert.equal(options.referrerPolicy,"no-referrer");
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    if (u.search) {
      const prefix=u.searchParams.get("prefix");
      const entries=Array.from({length:6},(_,i)=>prefix+"0"+(i+1)+".grib2");
      return new Response(entries.map(k=>"<Key>"+k+"</Key><Key>"+k+".idx</Key>").join(""));
    }
    const [,day,cycle,lead]=/hrrr\.(\d+)\/conus\/hrrr\.t(\d+)z\.wrfsubhf(\d+)\.grib2\.idx/.exec(u.pathname);
    const idx=inventory(day+cycle,Number(lead));
    return new Response(partial && cycle==="00" && lead==="04" ? idx.replace("1000 m","2000 m"):idx);
  });
  const first=await latestRun(now,times,signal);
  assert.equal(first.run,Date.UTC(2026,5,1,23));
  for (const time of times) assert.match(first.fields.get(time).path,/20260601\/conus\/hrrr\.t23z/);
  assert.equal(await latestRun(now,times,signal,first.run+1),null);
  partial=false;
  const updated=await latestRun(now,times,signal,first.run+1);
  assert.equal(updated.run,Date.UTC(2026,5,2));
  for (const time of times) assert.match(updated.fields.get(time).path,/20260602\/conus\/hrrr\.t00z/);
});

test("the field must match the cycle, height, size and exact requested byte range",async t=>{
  const idx=inventory('2026060123',1), run=Date.UTC(2026,5,1,23);
  const f=ranges(idx,run,1).get(run+60*60000);
  assert.equal(f.start,3000);
  assert.equal(f.end,3500);
  assert.equal(ranges(idx,run+3600000,1).size,0);
  assert.equal(ranges(idx.replaceAll('1000 m','4000 m'),run,1).size,0);
  assert.throws(()=>ranges(idx.replace('3500:', '2500:'),run,1));
  assert.throws(()=>ranges(idx.replace('3500:', '250000000:'),run,1));
  let status=200, length=500;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(options.headers.Range,'bytes=3000-3499');
    return new Response(new Uint8Array(length),{status,headers:{"content-length":"500"}});
  });
  const signal=new AbortController().signal;
  await assert.rejects(downloadField(f,signal));
  status=206;
  length=490;
  await assert.rejects(downloadField(f,signal));
  length=500;
  assert.equal((await downloadField(f,signal)).size,500);
});

test("a small synthetic GRIB2 field restores second differences and rejects wrong times and levels",()=>{
  const run=Date.UTC(2026,5,2,0),time=run+15*60000;
  // Four constant groups. Differences 0, 0, +80, -80, 0... produce a
  // jump from no echo to -5 dBZ, then hold that value through the last row.
  const data=[0,0,0,0,128,80, 80,160,0,80, 2,1,1,0];
  const b=Buffer.alloc(212+data.length+4);
  b.write('GRIB'); b[7]=2; b.writeUInt32BE(b.length,12); b.write('7777',b.length-4);
  let at=16;
  function section(number,length,values) {
    b.writeUInt32BE(length,at); b[at+4]=number;
    for (const [offset,value,bytes=1] of values) b.writeUIntBE(value,at+offset,bytes);
    at+=length;
  }
  const count=1799*1059;
  section(1,21,[[5,7,2],[12,2026,2],[14,6],[15,2]]);
  section(3,81,[[6,count,4],[12,30,2],[14,6],[30,1799,4],[34,1059,4],
    [38,21138123,4],[42,237280472,4],[47,38500000,4],[51,262500000,4],[55,3000000,4],
    [59,3000000,4],[64,64],[65,38500000,4],[69,38500000,4]]);
  section(4,34,[[9,16],[10,195],[18,15,4],[22,103],[24,1000,4]]);
  section(5,49,[[5,count,4],[9,3,2],[11,0xc1200000,4],[15,0x8004,2],[19,8],
    [21,1],[31,4,4],[41,1],[42,count-4,4],[46,8],[47,2],[48,2]]);
  section(6,6,[[5,255]]);
  section(7,5+data.length,[]);
  b.set(data,212);
  const values=reflectivity(b.buffer,run,time);
  assert.deepEqual([...values.slice(0,4)],[0,0,55,55]);
  assert.equal(values.at(-1),55);
  assert.throws(()=>reflectivity(b.buffer,run,time+900000));
  assert.throws(()=>reflectivity(b.buffer,run-3600000,time));
  assert.throws(()=>reflectivity(b.buffer.slice(0,-1),run,time));
  b.writeUInt32BE(4000,118+24);
  assert.throws(()=>reflectivity(b.buffer,run,time));
});

test("CONUS native cells map to forecast pixel centers on the NOAA spherical Lambert grid",()=>{
  const grid=forecastGrid(Date.UTC(2026,0,1)), field=new Uint8Array(1799*1059);
  // Independent PROJ control points, center, west and east.
  field[529*1799+899]=1;
  field[582*1799+688]=2;
  field[695*1799+1553]=3;
  const pixels=project(field,grid,[0,10,20,30]);
  assert.equal(pixels[575*grid.width+1425],10);
  assert.equal(pixels[515*grid.width+1055],20);
  assert.equal(pixels[464*grid.width+2600],30);
  assert.equal(pixels[0],0);
});

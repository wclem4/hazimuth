// Load matching modules on each versioned Home Assistant resource update.
const revision=new URL(import.meta.url).search;
const asset = path => new URL(path + revision, import.meta.url);
const [geo, paint, feeds, ui, maps, {ZoneAtlas}, airports, hazards] = await Promise.all(
  ["model.js","draw.js","feeds.js","ui.js","maps.js","zones.js","airports.js","alerts.js"].map(path => import(asset(path).href))
);
const prefsKey = "hazimuth:layers:v1";
const names = {weather:"Precipitation",lightning:"Lightning",aircraft:"Aircraft",warnings:"NWS alerts",map:"Basemap"};
const interval = {weather:120000,lightning:300000,aircraft:20000,warnings:120000};
const clock = new Intl.DateTimeFormat([], {hour:"numeric",minute:"2-digit"});
const stamp = ms => clock.format(new Date(ms));
const replayDelay = 200;
const rangeText = f => f.miles.toFixed(1) + " mi " + f.direction;
const altitude = f => f.alt == null ? "—" : Math.round(f.alt).toLocaleString("en-US") + " ft";
function make(tag, text, cls) {
  const el=document.createElement(tag);
  if (text) el.textContent=text;
  if (cls) el.className=cls;
  return el;
}

class HAzimuthMap extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode:"open"});
    this.shadowRoot.innerHTML=ui.template();
    const style=make("link");
    style.rel="stylesheet";
    style.href=asset("radar.css").href;
    this.shadowRoot.prepend(style);
    this.el=id=>this.shadowRoot.getElementById(id);
    this.all=selector=>this.shadowRoot.querySelectorAll(selector);
    this.el("legend").querySelector("b").style.backgroundImage=feeds.radarLegend;
    for (const [level,color] of hazards.severityColors) {
      const chip=make("span",level);
      chip.style.setProperty("--severity",color);
      this.el("severityKey").append(chip);
    }
    this.images=new feeds.Images();
    this.radar=geo.US;
    this.inRange=false;
    this.times={weather:[],lightning:[]};
    this.frames={};
    this.jobs=new Map();
    this.next={};
    this.failure=new Set();
    this.flights=[];
    this.symbols=[];
    this.airports=[];
    this.warnings=[];
    this.alertOrder=[];
    this.zones=new ZoneAtlas(()=>{if (this.active) {this.renderWarnings();this.status();}});
    this.replay=null;
    this.playing=false;
    this.visibility=()=>this.activate();
    this.view=new geo.Viewport();
    this.markers=new Map();
    this.options={};
    this.el("layers").onclick=()=>this.panel("options");
    this.el("trafficToggle").onclick=()=>this.panel("traffic");
    this.el("closeAirport").onclick=()=>this.panel(null);
    this.el("close").onclick=()=>this.select(null);
    this.el("zoomIn").onclick=()=>this.zoom(1.4);
    this.el("zoomOut").onclick=()=>this.zoom(1/1.4);
    this.el("locate").onclick=()=>{
      this.view.reset();
      this.drawBase();
    };
    this.shadowRoot.addEventListener("keydown",e=>{
      if (e.key==="Escape") {
        this.panel(null);
        this.el("scene").focus({preventScroll:true});
      }
    });
    ui.gestures(this.el("scene"),this.view,()=>{
      if (!this.el("traffic").hidden) this.togglePanels(null);
      if (!this.frameRequest) this.frameRequest=requestAnimationFrame(()=>this.paintGesture());
      clearTimeout(this.idle);
      this.idle=setTimeout(()=>this.finishMove(),112);
    },([px,py],target)=>{
      const badge=target.closest(".alert-badge");
      if (badge) {
        if (badge.isConnected) badge.click();
        return true;
      }
      const [x,y]=this.view.location(px,py);
      let nearest=null, best=20/this.view.scale;
      const time=performance.now();
      for (const flight of this.symbols) {
        const [fx,fy]=geo.flightPosition(flight,time);
        const distance=Math.hypot(fx-x,fy-y);
        if (distance<best) {nearest=flight; best=distance;}
      }
      if (!nearest && this.options.airports) {
        const field=airports.nearest(this.airports,x,y,this.view.scale);
        if (field) {this.showAirport(field);return true;}
      }
      if (!nearest && this.el("airport").hidden && !this.selected && this.el("options").hidden && this.el("traffic").hidden) {
        const alert=this.alertOrder.find(w=>w.rings.some(p=>geo.containsPoint(p,x,y)));
        if (alert) {
          this.openBulletin(alert);
          return true;
        }
      }
      this.pick(nearest);
      return !!nearest;
    },()=>this.finishMove());
    for(const btn of this.all("[data-layer]")) btn.onclick=()=>{
      const layer=btn.dataset.layer;
      this.options[layer]=!this.options[layer];
      this.adjust();
    };
    this.el("preset").onclick=()=>{
      if (this.weatherOnly()) {
        this.options.aircraft=true;
        this.options.airports=this.savedAirports ?? true;
        this.options.sweep=this.savedSweep ?? !matchMedia("(prefers-reduced-motion: reduce)").matches;
      } else {
        this.savedSweep=this.options.sweep;
        this.savedAirports=this.options.airports;
        this.options.airports=false;
        Object.assign(this.options,{weather:true,aircraft:false,sweep:false});
      }
      this.adjust();
    };
    this.el("opacity").oninput=e=>{
      this.options.opacity=Number(e.target.value);
      this.showOpacity();
      this.remember();
    };
    this.el("forecast").onclick=()=>this.toggleForecast();
    this.el("scrub").oninput=e=>{
      const index=Number(e.target.value);
      this.seek(!this.future && index===this.history.length-1?null:this.history[index],false);
    };
    this.el("play").onclick=()=>{
      if (this.playing) this.seek(this.replay,false);
      else this.seek(this.future && this.replay===this.history.at(-1)?this.history[0]:this.replay ?? this.history[0],true);
    };
    this.el("now").onclick=()=>this.seek(null,false);
  }

  setConfig(config) {
    let prefs={};
    try { prefs=JSON.parse(localStorage.getItem(prefsKey)) || {}; } catch {}
    for (const key of ["aircraft","trails","weather","lightning","sweep","warnings","airports"]) {
      const flag=prefs[key] ?? config.layers?.[key];
      this.options[key]=typeof flag==="boolean"?flag:true;
    }
    if (prefs.airports==null && config.layers?.airports==null) this.options.airports=this.options.aircraft;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches && prefs.sweep==null) this.options.sweep=false;
    const opacity=Number(prefs.opacity ?? config.opacity);
    this.options.opacity=opacity>=15 && opacity<=100 ? opacity : 65;
    this.configured=true;
    this.adjust(false);
  }

  set hass(hass) {
    const connected=hass.connected!==false;
    const reconnect=connected && (!this.hassAPI || this.hassAPI.connected===false);
    this.hassAPI=hass;
    if (reconnect) {
      this.settings=null;
      this.snapshot=null;
      delete this.next.aircraft;
    }
    if (this.settings && !this.settings.center) this.setCenter();
    this.activate();
  }

  async loadSettings() {
    if (this.loadingSettings || this.retrySettings) return;
    this.loadingSettings=true;
    const message=this.el("setup");
    try {
      this.settings=await this.hassAPI.callWS({type:"hazimuth/settings"});
      this.setCenter();
      message.hidden=true;
      this.activate();
    } catch {
      this.settings=null;
      message.hidden=false;
      message.textContent="Check the HAzimuth integration and its U.S. map center in Settings → Devices & services. Retrying…";
      clearTimeout(this.retrySettings);
      if (this.isConnected) this.retrySettings=setTimeout(()=>{
        this.retrySettings=null;
        this.activate();
      },30000);
    } finally {
      this.loadingSettings=false;
    }
  }

  setCenter() {
    const attributes=this.hassAPI.states["zone.home"]?.attributes;
    const {center,region}=this.settings;
    const [latitude,longitude]=center ?? [
      attributes?.latitude ?? this.hassAPI.config?.latitude ?? region[0],
      attributes?.longitude ?? this.hassAPI.config?.longitude ?? region[1]
    ];
    if (this.center?.latitude===latitude && this.center?.longitude===longitude) return;
    this.center={latitude,longitude};
    this.project=geo.projection(this.center);
    this.el("center").title=center?"Map center":"Home";
    this.el("center").firstElementChild.setAttribute("icon",center?"mdi:map-marker":"mdi:home");
    this.view.home=geo.world(longitude,latitude);
    this.snapshot=null;
    delete this.next.aircraft;
    this.view.reset();
    if (this.active) this.drawBase();
  }

  remember() {
    try {localStorage.setItem(prefsKey, JSON.stringify(this.options));} catch {}
  }

  connectedCallback() {
    this.observe=new IntersectionObserver(events=>{
      this.visible=events.at(-1).isIntersecting;
      this.activate();
    });
    this.observe.observe(this);
    const scene=this.el("scene");
    this.resize=new ResizeObserver(()=>{
      const {clientWidth:w,clientHeight:h}=scene;
      if (!w || !h) return;
      this.view.resize(w,h);
      this.activate();
      this.drawBase();
    });
    this.resize.observe(scene);
    document.addEventListener("visibilitychange",this.visibility);
  }

  disconnectedCallback() {
    this.visible=false;
    clearTimeout(this.retrySettings);
    this.retrySettings=null;
    this.activate();
    this.observe.disconnect();
    this.resize.disconnect();
    this.mapLayer?.destroy();
    this.mapLayer=null;
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest=null;
    document.removeEventListener("visibilitychange",this.visibility);
  }

  activate() {
    const ready=this.isConnected && this.visible && !document.hidden && this.hassAPI &&
      this.hassAPI.connected!==false && this.configured && this.view.width;
    if (ready && !this.settings) this.loadSettings();
    const active=!!(ready && this.settings);
    if (active===this.active) return;
    this.active=active;
    if (active) {
      this.radar=this.view.radarGrid(this.radar);
      this.inRange=this.view.coversFlights(this.settings);
      this.layerControls();
      this.drawBase();
      this.poll();
      this.updateFrames();
    } else {
      clearTimeout(this.timer);
      this.mapLayer?.stop();
      this.zones.stop();
      clearTimeout(this.idle);
      clearTimeout(this.retryMap);
      this.images.preload();
      this.images.renderer?.stop();
      clearTimeout(this.settle);
      clearTimeout(this.advance);
      this.playing=false;
      for (const key of this.jobs.keys()) this.cancel(key);
      this.el("sweep").hidden=true;
      cancelAnimationFrame(this.frameRequest);
      cancelAnimationFrame(this.badgeFrame);
      this.badgeFrame=null;
      this.frameRequest=null;
    }
  }

  enabled(layer) {
    if (layer==="map") return true;
    if (["aircraft","trails"].includes(layer) && !this.inRange) return false;
    if (layer==="sweep" && !this.view.contains(...this.view.home)) return false;
    return this.options[layer] && (this.replay===null || !["aircraft","warnings","sweep"].includes(layer));
  }

  cancel(key) {
    const job=this.jobs.get(key);
    if (job) {
      job.abort();
      this.jobs.delete(key);
    }
  }

  poll() {
    clearTimeout(this.timer);
    if (!this.active) return;
    const now=Date.now();
    for (const layer in interval) {
      if (!this.enabled(layer)) this.cancel(layer);
      else if (!this.jobs.has(layer) && !(this.next[layer]>now)) this.refresh(layer);
    }
    if (this.future && !this.playing && !this.jobs.has("forecast") && now>=this.next.forecast)
      this.loadForecast();
    this.expire(now);
    this.timer=setTimeout(()=>this.poll(),5000);
  }

  async refresh(layer) {
    const job=new AbortController(), {signal}=job;
    this.jobs.set(layer,job);
    try {
      if (layer==="aircraft") {
        const snapshot=await this.hassAPI.callWS({type:"hazimuth/aircraft"});
        if (signal.aborted) return;
        if (!Array.isArray(snapshot.flights) || !Number.isFinite(snapshot.time) ||
            Math.abs(Date.now()/1000-snapshot.time)>90) throw Error("Flight feed unavailable");
        this.snapshot=snapshot;
        this.renderTraffic();
      } else if (layer==="warnings") {
        const data=await feeds.warnings(signal);
        if (signal.aborted) return;
        this.warningData=data;
        this.warningTime=Date.now();
        this.renderWarnings();
      } else {
        const times=await feeds.scanTimes(layer,signal);
        if (signal.aborted) return;
        this.times[layer]=times;
        if (this.replay===null) this.updateFrames();
      }
      this.failure.delete(layer);
      this.next[layer]=Date.now()+interval[layer]-250;
    } catch {
      if (signal.aborted) return;
      this.failure.add(layer);
      this.next[layer]=Date.now()+Math.min(interval[layer],60000);
    } finally {
      if (!signal.aborted) {
        this.jobs.delete(layer);
        this.status();
      }
    }
  }

  expire(now) {
    if (this.snapshot && now/1000-this.snapshot.time>90) {
      this.snapshot=null;
      this.renderTraffic();
    }
    if (this.warningData && now-this.warningTime>5*60000) {
      this.warningData=null;
      this.renderWarnings();
    } else if (this.warnings.some(w=>w.expires<=now)) this.renderWarnings();
    this.status();
  }

  weatherOnly() {
    return this.options.weather && !this.options.aircraft && !this.options.airports && !this.options.sweep;
  }

  showOpacity() {
    this.el("opacity").value=this.options.opacity;
    this.shadowRoot.querySelector("output").textContent=this.options.opacity+"%";
    this.el("weather").style.opacity=this.options.opacity/100;
  }

  layerControls() {
    const enabled=!!this.settings?.radius_nm;
    const outside=!this.view.inRadarArea();
    this.el("national").hidden=!outside && this.radar!==geo.US;
    this.el("national").textContent=outside?"No radar":"U.S.";
    this.el("coverage").hidden=this.inRange;
    this.el("coverage").textContent=enabled?"Zoom in near the map center for aircraft and trails.":
      "Aircraft are disabled in the HAzimuth integration.";
    for (const btn of this.all("[data-layer]")) {
      const key=btn.dataset.layer;
      btn.disabled=(!this.inRange && ["aircraft","trails"].includes(key)) ||
        (key==="trails" && !this.options.aircraft);
      btn.setAttribute("aria-pressed",String(!!this.options[key]&&!btn.disabled));
    }
    const preset=this.el("preset");
    preset.hidden=!this.inRange;
    preset.title=this.weatherOnly()?"Show aircraft":"Weather only";
    preset.setAttribute("aria-label",preset.title);
    preset.setAttribute("aria-pressed",String(this.weatherOnly()));
  }

  adjust(save=true) {
    if (save) this.remember();
    if (!this.options.weather) {
      this.cancel("forecast");
      this.images.renderer?.stop();
      this.future=this.replay=this.frozen=null;
      this.playing=false;
      this.forecastFailed=false;
    }
    this.layerControls();
    this.el("opacity").parentElement.hidden=!this.options.weather;
    this.showOpacity();
    this.render();
    this.poll();
    this.updateFrames();
    this.activate();
  }

  zoom(factor) {
    if (!this.view.width) return;
    const center=[this.view.width/2,this.view.height/2];
    this.view.move(center,center,factor);
    this.drawBase();
  }

  pick(symbol) {
    if (!symbol?.count) {
      this.select(symbol);
      return;
    }
    this.select(null);
    // Keep the bubble centered and zoom far enough to split dense groups.
    this.focusFlight(symbol,Math.min(this.view.detailScale+1,this.view.scale*3));
  }

  focusFlight(flight,scale) {
    const view=this.view;
    view.move(view.pixel(flight.x,flight.y),[view.width/2,view.height/2],scale/view.scale);
    this.drawBase();
  }

  render() {
    if (!this.active || !this.view.width) return;
    this.renderWarnings();
    this.renderTraffic();
    this.status();
  }

  get history() { return this.frozen || geo.replayTimes(this.times.weather); }

  toggleForecast() {
    if (this.future) {this.seek(null,false);return;}
    if (this.playing) this.seek(this.replay,false);
    this.loadForecast();
  }

  async loadForecast(archiveOnly=false) {
    if (this.jobs.has("forecast")) return;
    const job=new AbortController(), now=Date.now();
    const current=this.future, rolling=current && this.history[0]<=now;
    this.jobs.set("forecast",job);
    this.next.forecast=Math.min(now+120000,feeds.forecastSteps(now)[0]);
    this.forecastFailed=false;
    this.status();
    // Keep the visible frame and its clock together until the replacement
    // has actually decoded. Never mix cycles, even on a mid-loop failure.
    let prepared;
    const sources=archiveOnly?[feeds.forecast]:[feeds.directForecast,feeds.forecast];
    const minimum=current ? current.run+(rolling?0:1) : 0;
    for (const source of sources) {
      try {
        const result=await source(job.signal,now,minimum);
        if (job.signal.aborted) return;
        if (!result) {
          if (current?.grid.fields && !rolling) break;
          continue;
        }
        const {run,times,fields}=result;
        if (!archiveOnly && run<minimum) break;
        const grid=geo.forecastGrid(run);
        if (fields) {
          grid.name="noaa:"+grid.name;
          grid.fields=fields;
        }
        const time=current && times.includes(this.replay)?this.replay:times[0];
        const frame=await this.images.get("weather",time,grid,job.signal);
        if (job.signal.aborted) {frame.image.close();return;}
        prepared={frame,times};
        break;
      } catch {
        if (job.signal.aborted) return;
      }
    }
    this.jobs.delete("forecast");
    if (!prepared) {
      if (current && now-current.run>5*3600000) this.seek(null,false);
      this.forecastFailed=!current || archiveOnly || !!rolling;
      this.status();
      return;
    }
    const {frame,times}=prepared, {grid,time}=frame;
    this.future={run:grid.run,grid};
    this.frozen=times;
    this.frames.weather?.image.close();
    this.frames.weather={...frame,requested:grid};
    this.drawFrame("weather");
    if (!grid.fields) this.images.renderer?.stop();
    const credit=this.el("forecastCredit").querySelector("a");
    credit.textContent=grid.fields?"HRRR · NOAA":"HRRR · IEM";
    credit.href=grid.fields?"https://registry.opendata.aws/noaa-hrrr-pds/":"https://mesonet.agron.iastate.edu/GIS/model.phtml";
    this.seek(time,false);
  }

  seek(time, playing) {
    this.cancel("forecast");
    this.forecastFailed=false;
    if (time==null) {
      this.images.renderer?.stop();
      this.future=this.frozen=null;
    } else if (!this.frozen) this.frozen=this.history;
    const modeChanged=(this.replay===null)!=(time==null);
    this.replay=time ?? null;
    this.playing=playing;
    // Live-only layers stay hidden for the entire loop. Advancing the
    // clock shouldn't rebuild map labels or restart the feed timers.
    if (modeChanged) {
      this.renderWarnings();
      this.renderTraffic();
      this.poll();
    }
    this.updateFrames();
  }

  drawFrame(name) {
    const frame=this.frames[name];
    if (!this.buffer || !frame || !this.enabled(name)) return;
    const v=this.buffer;
    for (const id of name==="lightning"?["lightning","activity"]:["weather"]) {
      const canvas=this.el(id);
      canvas.style.width=v.width+"px";
      canvas.style.height=v.height+"px";
      canvas.style.transform="translate("+(-v.padX)+"px,"+(-v.padY)+"px)";
      // NOAA scans have far fewer source pixels than a high-DPI phone.
      // Keep icons crisp without paying that cost on both image layers.
      v.ratio=id==="activity"?Math.min(2,window.devicePixelRatio||1,Math.sqrt(2400000/(v.width*v.height))):
        Math.min(1.5,window.devicePixelRatio||1,Math.max(1,1/(v.scale*frame.grid.dx)));
      if (id==="activity") {
        this.bolts=paint.activity(canvas,frame,v).map(([x,y])=>[x-v.padX,y-v.padY]);
        this.queueBadges();
      }
      else paint.raster(canvas,frame,v);
    }
  }

  async image(name,time) {
    const key=name+"Image";
    if (!this.enabled(name) || !time) {
      this.cancel(key);
      this.frames[name]?.image.close();
      delete this.frames[name];
      this.failure.delete(key);
      this.el(name).hidden=true;
      return;
    }
    const grid=this.future?.grid ?? this.radar;
    if (this.frames[name]?.time===time && this.frames[name].requested===grid) {
      this.cancel(key);
      this.failure.delete(key);
      return this.frames[name];
    }
    const current=this.jobs.get(key);
    if (current?.time===time && current.grid===grid) return current.promise;
    this.cancel(key);
    const job=new AbortController();
    job.time=time;
    job.grid=grid;
    this.jobs.set(key,job);
    const decode=name==="lightning" ? (...args)=>this.mapLayer?.density(...args) : null;
    job.promise=this.images.get(name,time,grid,job.signal,decode).catch(err=>{
      if (job.signal.aborted || grid===geo.US || grid.run) throw err;
      // An unavailable detail image must not erase a usable overview.
      return this.images.get(name,time,geo.US,job.signal,decode);
    }).then(frame=>{
      if (job.signal.aborted) {
        frame.image.close();
        return;
      }
      this.failure.delete(key);
      return {...frame,requested:grid};
    }).catch(()=>{
      if (job.signal.aborted) return;
      this.failure.add(key);
      this.next[name]=Date.now()+45000;
    }).finally(()=>{
      if (job.signal.aborted) return;
      this.jobs.delete(key);
    });
    return job.promise;
  }

  async updateFrames() {
    clearTimeout(this.advance);
    if (!this.active) return;
    const generation=this.generation=(this.generation || 0)+1;
    const rain=this.replay ?? this.times.weather.at(-1);
    const lightning=this.future?null:this.replay===null?this.times.lightning.at(-1):
      geo.lightningAt(this.times.lightning,this.replay);
    const commit=(name,frame)=>{
      if (!this.active || this.generation!==generation) return;
      if (frame) {
        if (frame!==this.frames[name]) {
          this.frames[name]?.image.close();
          this.frames[name]=frame;
          this.drawFrame(name);
        }
      } else {
        this.frames[name]?.image.close();
        delete this.frames[name];
      }
    };
    const weatherRequest=this.image("weather",rain);
    const lightningRequest=this.image("lightning",lightning);
    this.images.preload(this.future?.grid ?? this.radar,this.playing ?
      geo.upcoming(this.history,rain,!this.future && this.options.lightning?this.times.lightning:[]) : []);
    this.status();
    if (this.replay!==null) {
      // Present historical scans as a pair. Otherwise a fast radar response
      // could briefly appear under a lightning layer from a different storm.
      const [weather,bolts]=await Promise.all([weatherRequest,lightningRequest]);
      if (!weather && this.generation===generation && this.active && this.future?.grid.fields) {
        this.playing=false;
        this.loadForecast(true);
        return;
      }
      commit("weather",weather);
      commit("lightning",bolts);
      this.status();
    } else {
      // A slow or unavailable source must not block the other live layers.
      weatherRequest.then(frame=>{commit("weather",frame);this.status();});
      lightningRequest.then(frame=>{commit("lightning",frame);this.status();});
      return;
    }
    if (!this.active || this.generation!==generation || !this.playing) return;
    this.advance=setTimeout(()=>{
      const index=this.history.indexOf(this.replay);
      if (index<0 || index===this.history.length-1) this.seek(this.future?this.replay:null,false);
      else this.seek(this.history[index+1],true);
    },replayDelay);
  }

  status() {
    const now=Date.now(), replay=this.replay!==null, o=this.options;
    const unavailable = new Set();
    const future=this.future, pending=this.jobs.has("forecast");
    const forecast=this.el("forecast");
    forecast.disabled=pending && !future;
    forecast.setAttribute("aria-pressed",String(!!future));
    forecast.textContent=future?"Live":pending?"Loading…":this.forecastFailed?"Retry":"Forecast";
    forecast.setAttribute("aria-label",future?"Return to live radar":this.forecastFailed?"Forecast unavailable. Retry":"Show three-hour forecast");
    this.el("forecastNote").hidden=!future;
    this.el("forecastCredit").hidden=!future;
    this.el("flightCredit").hidden=!!future || !this.settings?.radius_nm;
    this.el("forecastError").hidden=!this.forecastFailed && !(future && this.failure.has("weatherImage"));
    if (future) {
      const day=new Date(future.run).toDateString()===new Date(now).toDateString()?"":"yesterday ";
      this.el("forecastNote").textContent="HRRR simulated radar · 15-minute steps · Model run "+day+stamp(future.run);
    }
    for (const key of this.failure) {
      const name=key.replace(/Image$/,"");
      if (this.enabled(name)) unavailable.add(names[name]);
    }
    this.el("timeline").hidden=!o.weather;
    this.el("legend").hidden=!o.weather;
    this.el("stamps").hidden=!!future;
    this.el("hazardKey").hidden=!this.enabled("warnings");
    this.el("conditions").hidden=!o.weather && !o.lightning;
    for (const [key,id,label,max] of [["weather","rainTime","Radar scan",12],["lightning","boltTime","Lightning",40]]) {
      const time=this.frames[key]?.time;
      const stale=!replay && time && now-time>max*60000;
      const mismatched=replay ? (key==="weather" ? time!==this.replay :
        !time || time>this.replay || this.replay-time>16*60000) : time!==this.times[key].at(-1);
      const buffering=this.playing && this.frames.weather?.time < this.replay &&
        !!this.frames.weather.grid.run===!!future;
      this.el(key).hidden=!o[key] || !time || stale || (mismatched && !buffering);
      if (o[key] && stale) unavailable.add(names[key]);
      const el=this.el(id);
      el.hidden=!o[key] || !!future;
      const bad=unavailable.has(names[key]);
      const when=!this.el(key).hidden ? geo.observationTime(clock,key,time) :
        bad?"unavailable":replay&&!this.jobs.has(key+"Image")?"—":"…";
      if (!el.firstChild) {
        const icon=make("ha-icon");
        icon.setAttribute("icon",key==="weather"?"mdi:weather-pouring":"mdi:lightning-bolt");
        el.append(icon,document.createTextNode(label+" "),make("time",when));
      } else if (el.lastChild.textContent!==when) el.lastChild.textContent=when;
    }
    if (this.zones.incomplete) unavailable.add("NWS boundaries");
    const issue=this.el("issues");
    issue.hidden=!unavailable.size;
    issue.textContent=unavailable.size?"Checking again · "+[...unavailable].join(", "):"";
    const hasLive=(this.enabled("aircraft") && this.snapshot) || !this.el("weather").hidden || !this.el("lightning").hidden;
    const mode=future?"Forecast":replay?"Replay":unavailable.size?"Delayed":hasLive?"Live":
      o.weather||o.lightning||this.enabled("aircraft")?"Loading":"Map";
    this.el("mode").textContent=mode;
    this.el("mode").dataset.state=mode;
    this.el("sweep").hidden=!this.active || !this.enabled("sweep") || !hasLive;
    this.el("replaying").hidden=!replay;
    const history=this.history, end=history.length-1;
    const play=this.el("play"), scrub=this.el("scrub");
    play.disabled=scrub.disabled=history.length<2;
    play.firstElementChild.setAttribute("icon",this.playing?"mdi:pause":"mdi:play");
    const sequence=future?"forecast":"radar history";
    play.setAttribute("aria-label",(this.playing?"Pause ":"Play ")+sequence);
    scrub.setAttribute("aria-label",future?"Forecast time":"Weather history");
    scrub.max=Math.max(end,1);
    // Keep the clock and scrubber on the visible pair while the next loads.
    const shown=this.playing && !this.el("weather").hidden ?
      this.frames.weather.time : this.replay;
    scrub.value=replay?history.indexOf(shown):Math.max(end,1);
    scrub.setAttribute("aria-valuetext",replay?stamp(shown):"Latest");
    const time=replay?shown:!this.el("weather").hidden?this.frames.weather.time:null;
    this.el("now").textContent=time?stamp(time):"Live";
    if (future && new Date(time).toDateString()!==new Date(now).toDateString())
      this.el("now").textContent=new Date(time).toLocaleDateString([],{weekday:"short"})+" "+stamp(time);
    this.el("now").setAttribute("aria-pressed",String(!replay));
  }

  // Pan the rendered layers as a single surface. Repaint at rest and
  // before a long gesture reaches the edge of the extra map margin.
  paintGesture() {
    this.frameRequest=null;
    if (!this.active || !this.anchor) return;
    const v=this.view;
    const {transform,scale,x,y}=geo.placement(this.anchor,v);
    this.el("motion").style.transform=transform;
    const box=this.buffer;
    if (x>box.padX*scale || y>box.padY*scale ||
        x+(v.width+box.padX)*scale<v.width || y+(v.height+box.padY)*scale<v.height ||
        scale>2.4) this.drawBase();
    else if (this.mapBox && this.mapLayer?.ready) {
      const m=this.mapBox;
      const footprint=Math.max(Math.abs(m.x-v.x)/m.width,Math.abs(m.y-v.y)/m.height)*m.scale;
      if ((footprint>.075 || m.scale>v.scale*1.15) && performance.now()>(this.nextMap || 0)) {
        this.nextMap=performance.now()+170;
        this.mapLayer.update(v,this.symbols,this.options.airports);
      }
    }
  }

  finishMove() {
    clearTimeout(this.idle);
    if (this.active) this.drawBase();
  }

  positionMap() {
    if (!this.mapBox || !this.anchor) return;
    const {width,height}=this.mapBox;
    const {transform}=geo.placement(this.mapBox,this.anchor);
    for (const id of ["base","labels"]) {
      const style=this.el(id).style;
      style.width=width+"px";
      style.height=height+"px";
      style.transform=transform;
    }
  }

  showMap({base,labels,markers,box,error,unavailable}) {
    if (error || unavailable) {
      this.failure.add("map");
      this.status();
      clearTimeout(this.retryMap);
      this.retryMap=setTimeout(()=>this.drawMap(),60000);
      return;
    }
    if (this.failure.delete("map")) this.status();
    for (const [name,bitmap] of [["base",base],["labels",labels]]) {
      if (!bitmap) continue;
      const canvas=this.el(name);
      if (canvas.width!==bitmap.width) canvas.width=bitmap.width;
      if (canvas.height!==bitmap.height) canvas.height=bitmap.height;
      const output=bitmap instanceof ImageBitmap && canvas.getContext("bitmaprenderer");
      if (output) output.transferFromImageBitmap(bitmap);
      else {
        const ctx=canvas.getContext("2d");
        ctx.globalCompositeOperation="copy";
        ctx.drawImage(bitmap,0,0);
        bitmap.close?.();
      }
    }
    this.airports=markers || [];
    this.mapBox=box;
    this.positionMap();
    this.mapReady=true;
  }

  drawMap() {
    if (!this.active || !this.anchor) return;
    this.mapLayer ??= new maps.MapLayer(result=>this.showMap(result));
    this.mapLayer.update(this.anchor,this.symbols,this.options.airports);
  }

  drawBase() {
    const view=this.view;
    if (!this.active || !view.width || !this.configured || !this.settings) return;
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest=null;
    this.anchor=Object.assign(new geo.Viewport(),view);
    this.buffer=geo.buffered(view);
    this.el("motion").style.transform="";
    this.positionMap();
    if (this.inRadarArea!==view.inRadarArea()) {
      this.inRadarArea=view.inRadarArea();
      this.layerControls();
    }
    const inRange=view.coversFlights(this.settings);
    if (this.inRange!==inRange) {
      this.inRange=inRange;
      this.layerControls();
      this.poll();
    }
    // Pan without repeatedly fetching images. Keep the same replay timestamp.
    clearTimeout(this.settle);
    const region=view.radarGrid(this.radar);
    if (region!==this.radar && this.active) this.settle=setTimeout(()=>{
      this.radar=region;
      this.layerControls();
      this.updateFrames();
    },200);
    const [x,y]=view.pixel(...view.home);
    for (const el of [this.el("sweep"),this.el("center")]) {
      el.style.left=x+"px";
      el.style.top=y+"px";
      el.style.visibility=view.contains(...view.home)?"visible":"hidden";
    }
    const radius=Math.hypot(Math.max(x,view.width-x),Math.max(y,view.height-y));
    this.el("sweep").style.width=Math.ceil(Math.min(radius,Math.hypot(view.width,view.height)))+"px";
    const bar=view.scaleBar();
    this.el("scale").style.width=bar.width+"px";
    const scale=bar.miles+" mi";
    if (this.el("scale").textContent!==scale) this.el("scale").textContent=scale;
    this.el("zoomIn").disabled=view.scale>=view.max;
    this.el("zoomOut").disabled=view.scale<=view.min;
    for (const name of ["weather","lightning"]) this.drawFrame(name);
    this.renderWarnings();
    this.renderTraffic();
  }

  drawDecorations() {
    this.drawMap();
    const trails=this.el("trails");
    const tracks=this.symbols===this.flights?this.flights:
      this.flights.filter(f=>f.id===this.selected);
    trails.hidden=!this.enabled("aircraft") || !this.options.trails || !tracks.length;
    if (!trails.hidden) paint.tracks(trails,this.anchor,geo.world,tracks,this.selected);
  }

  hazardIcon(w) {
    const icon=make("ha-icon");
    icon.setAttribute("icon","mdi:"+w.icon);
    icon.setAttribute("aria-hidden","true");
    return icon;
  }

  openBulletin(warning) {
    const el=this.el("alerts"), item=el.querySelectorAll(".bulletin")[this.warnings.indexOf(warning)];
    if (!item) return;
    this.panel(null);
    item.open=!item.open;
    if (item.parentElement.tagName==="DETAILS") item.parentElement.open=item.open;
    if (item.open) el.scrollTop+=item.getBoundingClientRect().top-el.getBoundingClientRect().top-8;
  }

  // Air traffic, lightning and alerts can finish together. Lay out badges
  // once at rest, then let them move with the map throughout a gesture.
  queueBadges() {
    const layer=this.el("warningPins");
    if (!this.warnings.length) {
      if (layer.childElementCount) layer.replaceChildren();
      return;
    }
    if (this.badgeFrame) return;
    this.badgeFrame=requestAnimationFrame(()=>{
      this.badgeFrame=null;
      if (!this.active || !this.warnings.length) return;
      const view=this.anchor;
      const [hx,hy]=view.pixel(...view.home);
      const blocked=[[hx-17,hy-17,hx+17,hy+17]];
      // Only reserve the controls themselves. A narrow strip between them
      // may be the only visible part of an alert at the edge of the map.
      const scene=this.el("scene").getBoundingClientRect();
      for (const control of this.all("header .glass, #alerts, nav, #timeline, #scale, #credit")) {
        const box=control.getBoundingClientRect();
        if (box.width && box.height) blocked.push([box.left-scene.left-3,box.top-scene.top-3,
          box.right-scene.left+3,box.bottom-scene.top+3]);
      }
      if (!this.el("lightning").hidden) {
        for (const [x,y] of this.bolts || []) blocked.push([x-13,y-13,x+13,y+13]);
      }
      for (const symbol of this.symbols) {
        const [x,y]=view.pixel(symbol.x,symbol.y);
        blocked.push([x-15,y-15,x+15,y+15]);
      }
      const ctx=this.el("warnings").getContext("2d");
      ctx.font="600 12px system-ui,sans-serif";
      const pins=hazards.badges(this.alertOrder,view,text=>ctx.measureText(text).width,blocked);
      layer.replaceChildren(...pins.map(({warning:w,x,y,full,small})=>{
        const pin=make("button",full?w.event:null,"alert-badge");
        pin.classList.toggle("watch",w.watch);
        pin.classList.toggle("compact",!full);
        pin.classList.toggle("small",small);
        pin.title=w.event+" · "+w.severity;
        pin.setAttribute("aria-label",pin.title);
        pin.setAttribute("aria-controls","alerts");
        pin.style.setProperty("--severity",w.color);
        pin.style.left=x+"px";
        pin.style.top=y+"px";
        pin.prepend(this.hazardIcon(w));
        // Pointer capture is on the scene. It forwards taps here, never drags.
        pin.onclick=e=>{if (!e.detail) this.openBulletin(w);};
        return pin;
      }));
    });
  }

  renderWarnings() {
    this.zones.incomplete=false;
    if (!this.enabled("warnings")) this.zones.stop();
    this.alertOrder=this.enabled("warnings") ?
      hazards.styleWarnings(geo.warningsWithin(this.warningData,this.anchor,Date.now(),this.zones)) : [];
    this.el("warnings").hidden=!this.alertOrder.length;
    if (this.alertOrder.length) paint.warnings(this.el("warnings"),this.anchor,this.alertOrder);
    // The banner and its first item describe the same alert. Keep warnings
    // before watches when both cover the map center.
    this.warnings=this.alertOrder.slice().sort((a,b)=>Number(b.centered)-Number(a.centered));
    this.queueBadges();
    const key=this.warnings.map(w=>w.event+w.severity+w.headline+w.expires+w.area+w.centered).join("|");
    if (key===this.alertKey) return;
    this.alertKey=key;
    const alerts=this.el("alerts");
    alerts.hidden=!this.warnings.length;
    const items=this.warnings.map(w=>{
      const details=make("details",null,"bulletin");
      const until=new Date(w.until).toDateString()===new Date().toDateString() ?
        stamp(w.until) : new Date(w.until).toLocaleString([],{weekday:"short",hour:"numeric",minute:"2-digit"});
      const summary=make("summary",w.event+" · Until "+until);
      summary.prepend(this.hazardIcon(w));
      details.style.setProperty("--severity",w.color);
      details.append(summary);
      details.ontoggle=()=>{
        if (!details.open || details.childElementCount>1) return;
        details.append(make("p","NWS severity · "+w.severity,"severity"));
        for (const text of new Set([w.headline,w.area,w.description,w.instruction])) {
          if (text) details.append(make("p",text));
        }
      };
      return details;
    });
    if (items.length>1) {
      const group=make("details");
      const watches=this.warnings.filter(w=>w.watch).length, warnings=items.length-watches;
      const center=this.warnings[0].centered?this.warnings[0]:null;
      const summary=center?center.event+" + "+(items.length-1)+" more":warnings && watches ?
        warnings+(warnings===1?" warning":" warnings")+" · "+watches+(watches===1?" watch":" watches") :
        this.warnings[0].event+" + "+(items.length-1)+" more";
      const heading=make("summary",summary);
      if (center || !(warnings && watches)) {
        const first=this.warnings[0];
        heading.style.setProperty("--severity",first.color);
        heading.prepend(this.hazardIcon(first));
      }
      group.append(heading,...items);
      alerts.replaceChildren(group);
    } else alerts.replaceChildren(...items);
  }

  renderTraffic() {
    const on=this.enabled("aircraft");
    this.el("trafficToggle").hidden=!on;
    if (!on && !this.el("traffic").hidden) this.panel(null);
    const previous=new Map(this.symbols.map(f=>[f.id,f]));
    const flights=this.flights=on?geo.flightsInView(this.snapshot,this.project,this.anchor,Date.now()/1000):[];
    const space=this.el("airspace");
    const symbols=this.symbols=geo.clusterFlights(flights,this.anchor);
    space.classList.toggle("compact",symbols!==flights);
    space.classList.toggle("dense",flights.length>24);
    const visible=new Set();
    const fresh=this.shownSnapshot!==this.snapshot;
    this.shownSnapshot=this.snapshot;
    const time=performance.now();
    const smooth=!matchMedia("(prefers-reduced-motion: reduce)").matches && symbols===flights;
    for (const f of symbols) {
      visible.add(f.id);
      let marker=this.markers.get(f.id);
      if (!marker) {
        marker=make("button",null,f.count?"plane group":f.rotor?"plane rotor":"plane");
        marker.dataset.flight=f.id;
        marker.onclick=e=>{
          // Pointer taps are handled on the map so overlapping targets
          // resolve to the closest plane. Keep native keyboard activation.
          if (!e.detail) this.pick(this.symbols.find(p=>p.id===f.id));
        };
        this.markers.set(f.id,marker);
        space.append(marker);
      }
      if (f.count) {
        if (marker.textContent!==String(f.count)) {
          marker.textContent=String(f.count);
          marker.title="Zoom in on "+f.count+" aircraft";
          marker.setAttribute("aria-label",marker.title);
        }
      } else if (!marker.firstChild || fresh) {
        marker.replaceChildren(paint.aircraftIcon(f));
        marker.setAttribute("aria-label",f.name+", "+rangeText(f));
        marker.setAttribute("aria-pressed",String(f.id===this.selected));
        marker.title=f.name;
      }
      const prior=previous.get(f.id);
      if (smooth) f.motion=fresh?geo.flightMotion(prior,f,time,interval.aircraft-500):prior?.motion;
      if (f.motion?.end<=time) f.motion=null;
      this.placeMarker(marker,f,time);
    }
    for (const [id,marker] of this.markers) {
      if (visible.has(id)) continue;
      marker.remove();
      this.markers.delete(id);
    }
    if (this.selected && !visible.has(this.selected)) this.select(null);
    else {
      if (this.selected && fresh) this.showDetails(flights.find(f=>f.id===this.selected));
      this.drawDecorations();
    }
    this.queueBadges();
    this.el("count").textContent=this.snapshot?String(flights.length):"…";
    if (!this.el("traffic").hidden) this.renderList();
  }

  placeMarker(marker,f,time) {
    // The browser composites two transforms. No redraw loop, position polling
    // or animation of the basemap, including during a drag.
    marker.glide?.cancel();
    marker.querySelector(".leg")?.remove();
    const translate=(x,y)=>"translate("+x+"px,"+y+"px) translate(-50%,-50%)";
    const [x,y]=this.anchor.pixel(f.x,f.y);
    marker.style.transform=translate(x,y);
    const m=f.motion;
    if (!m) return;
    const [a,b]=this.anchor.pixel(m.x,m.y);
    const timing={duration:m.end-m.start,delay:m.start-time};
    marker.glide=marker.animate({transform:[translate(a,b),translate(x,y)]},timing);
    if (!this.options.trails || !f.trail?.length) return;
    const leg=make("i",null,"leg");
    leg.style.width=Math.hypot(a-x,b-y)+"px";
    leg.style.rotate=Math.atan2(b-y,a-x)+"rad";
    marker.prepend(leg);
    leg.animate({transform:["scaleX(0)","scaleX(1)"]},timing);
  }

  renderList() {
    const rows=[];
    for (const f of this.flights.slice(0,this.listLimit)) {
      const row=make("button",null,"row");
      const title=make("span",f.name),stats=make("span",rangeText(f));
      title.append(make("small",f.model || f.operator || f.reg || (f.rotor?"Helicopter":"Aircraft")));
      stats.append(make("small",altitude(f)));
      row.append(paint.aircraftIcon(f),title,stats);
      row.dataset.flight=f.id;
      row.onclick=()=>{
        this.togglePanels(null);
        if (this.view.scale<this.view.detailScale) this.focusFlight(f,this.view.detailScale+1);
        this.select(f);
      };
      rows.push(row);
    }
    if (this.flights.length>this.listLimit) {
      const more=make("button","Show more aircraft","row");
      more.onclick=()=>{ this.listLimit+=40; this.renderList(); };
      rows.push(more);
    }
    if (!rows.length) rows.push(make("div",this.snapshot?
      "No aircraft in view.":this.failure.has("aircraft")?"Flight data unavailable.":"Checking for aircraft…","empty"));
    const focus=this.shadowRoot.activeElement;
    this.el("list").replaceChildren(...rows);
    this.el("seen").textContent=this.snapshot?"Nearest first · "+stamp(this.snapshot.time*1000):"";
    if (focus?.classList.contains("row"))
      rows.find(btn=>btn.dataset.flight===focus.dataset.flight)?.focus({preventScroll:true});
  }

  panel(name) {
    if (name && !this.el(name).hidden) name=null;
    if (this.selected) this.select(null);
    this.togglePanels(name);
    if (name==="traffic") {
      this.listLimit=40;
      this.renderList();
      this.el("traffic").scrollTop=0;
    }
  }

  showAirport(field) {
    this.panel("airport");
    this.el("airport").hidden=false;
    this.el("airportCode").textContent=[field.code,field.iata].filter(Boolean).join(" · ");
    this.el("airportName").textContent=field.name;
    const miles=Math.hypot(...this.project(field.lon,field.lat));
    const elevation=field.elevation==null?null:field.elevation.toLocaleString("en-US")+" ft elevation";
    this.el("airportData").textContent=[miles.toFixed(1)+(this.settings.center?" mi from map origin":" mi from home"),elevation].filter(Boolean).join(" · ");
    const rows=field.runways.map(r=>{
      const row=make("div");
      const size=r.length ? r.length.toLocaleString("en-US")+(r.width?" × "+r.width:"")+" ft" : null;
      row.append(make("b",r.name || (field.kind==="heliport"?"Pad":"Runway")),
        [size,r.surface].filter(Boolean).join(" · "));
      return row;
    });
    this.el("runways").replaceChildren(...rows);
    this.el("airport").scrollTop=0;
  }

  togglePanels(name) {
    this.el("airport").hidden=name!=="airport";
    for (const [box,button] of [["options","layers"],["traffic","trafficToggle"]]) {
      this.el(box).hidden=name!==box;
      this.el(button).setAttribute("aria-expanded",String(name===box));
    }
  }

  select(f) {
    this.togglePanels(null);
    this.markers.get(this.selected)?.setAttribute("aria-pressed","false");
    this.selected=f?.id;
    this.el("detail").hidden=!f;
    this.drawDecorations();
    if (f) {
      this.markers.get(f.id)?.setAttribute("aria-pressed","true");
      this.showDetails(f);
    }
  }

  showDetails(f) {
    this.el("callsign").textContent=[f.name,f.name!==f.reg&&f.reg].filter(Boolean).join(" · ");
    this.el("distance").textContent=rangeText(f);
    this.el("type").textContent=[f.model || (f.rotor?"Helicopter":"Aircraft"),f.operator].filter(Boolean).join(" · ");
    this.el("alt").textContent=altitude(f)+(f.rate>250?" ↑":f.rate< -250?" ↓":"");
    this.el("speed").textContent=f.speed==null?"—":Math.round(f.speed)+" kt";
    this.el("heading").textContent=f.track==null?"—":Math.round(f.track)%360+"°";
    const links=this.el("links");
    links.replaceChildren(...geo.flightLinks(f).map(([name,url])=>{
      const a=make("a",name);
      a.href=url;
      a.target="_blank";
      a.rel="noopener noreferrer";
      const icon=make("ha-icon");
      icon.setAttribute("icon","mdi:open-in-new");
      a.append(icon);
      return a;
    }));
    links.hidden=!links.childElementCount;
  }
}

if (!customElements.get("hazimuth-map")) customElements.define("hazimuth-map",HAzimuthMap);
// A dashboard may still have the original resource URL saved.
if (!customElements.get("hazimuth-card")) await import(asset("loader.js").href);

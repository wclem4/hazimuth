// Home Assistant loads this on every dashboard. Load the map on first use.
const cardURL=new URL("hazimuth-card.js"+new URL(import.meta.url).search,import.meta.url);

class HAzimuthCard extends HTMLElement {
  static getStubConfig() { return {opacity:65}; }
  getCardSize() { return 13; }

  setConfig(config) {
    this.config=config;
    this.map?.setConfig(config);
  }

  set hass(hass) {
    this.state=hass;
    if (this.map) this.map.hass=hass;
  }

  async connectedCallback() {
    if (this.map) return;
    this.style.display="block";
    this.textContent="Loading HAzimuth…";
    try {
      if (!customElements.get("hazimuth-map")) await import(cardURL.href);
      if (!this.isConnected || this.map) return;
      const map=document.createElement("hazimuth-map");
      if (this.config) map.setConfig(this.config);
      if (this.state) map.hass=this.state;
      this.map=map;
      this.replaceChildren(map);
    } catch {
      this.textContent="HAzimuth could not load. Refresh the dashboard to retry.";
    }
  }
}

// HA loads integration modules early, before the dashboard registry is ready.
if (typeof document !== "undefined") await customElements.whenDefined("home-assistant");
if (!customElements.get("hazimuth-card")) customElements.define("hazimuth-card", HAzimuthCard);
// Existing dashboards use this tag. Only advertise the new name in the card picker.
if (!customElements.get("outpost-radar")) customElements.define("outpost-radar", class extends HAzimuthCard {});
window.customCards ||= [];
if (!window.customCards.some(c => c.type === "hazimuth-card")) window.customCards.push({
  type: "hazimuth-card", name: "HAzimuth", description: "Weather radar, lightning and aircraft"
});

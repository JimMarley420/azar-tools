// Monde principal (world: MAIN) : capture l'adresse publique de la personne
// distante du chat Azar en interceptant les candidats ICE « srflx » des pairs
// WebRTC, puis la remonte au content script via window.postMessage.
(() => {
  try {
    if (window.__azarIpHooked) return;
    window.__azarIpHooked = true;

    const seen = new Set();
    const post = (ip) => {
      if (!ip || seen.has(ip)) return;
      seen.add(ip);
      try { (window.top || window).postMessage({ __azar: 'remote-ip', ip }, '*'); } catch {}
    };

    // Ex : candidate:1 1 udp 2122260223 192.0.2.1 5678 typ srflx raddr ...
    // L'adresse publique est le 5e champ des candidats « srflx ».
    function extractIp(candidateStr) {
      if (!candidateStr || typeof candidateStr !== 'string') return null;
      if (!candidateStr.includes('srflx')) return null;
      const parts = candidateStr.split(' ');
      const ip = parts[4];
      return ip && !ip.startsWith('[') ? ip : null; // IPv4 seulement
    }

    const Orig = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!Orig || !Orig.prototype) return;

    const origAddIce = Orig.prototype.addIceCandidate;
    Orig.prototype.addIceCandidate = function (candidate, ...rest) {
      try {
        if (candidate && candidate.candidate) {
          const ip = extractIp(candidate.candidate);
          if (ip) post(ip);
        }
      } catch {}
      return origAddIce.call(this, candidate, ...rest);
    };

    const origSetRemote = Orig.prototype.setRemoteDescription;
    Orig.prototype.setRemoteDescription = function (desc, ...rest) {
      try {
        if (desc && typeof desc.sdp === 'string') {
          const re = /candidate:([^\r\n]*)/g;
          let m;
          while ((m = re.exec(desc.sdp))) {
            const ip = extractIp(m[1]);
            if (ip) post(ip);
          }
        }
      } catch {}
      return origSetRemote.call(this, desc, ...rest);
    };
  } catch {}
})();
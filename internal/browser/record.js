(() => {
  let canvas, ctx, stream, recorder, chunks = [], total = 0, mime = "", begun = false;
  const rec = {};
  rec.start = (width, height) => {
    canvas = document.createElement("canvas");
    canvas.width = width || 1280;
    canvas.height = height || 800;
    ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    stream = canvas.captureStream(30);
    const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8"];
    mime = types.find(t => MediaRecorder.isTypeSupported(t)) || "video/webm";
    recorder = new MediaRecorder(stream, {mimeType: mime, videoBitsPerSecond: 4000000});
    chunks = [];
    total = 0;
    recorder.ondataavailable = e => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
        total += e.data.size;
      }
    };
    return true;
  };
  rec.push = async (b64) => {
    if (!ctx) return false;
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = "data:image/jpeg;base64," + b64;
    });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    // Starting with the first image keeps a black frame out of the video.
    if (!begun) {
      begun = true;
      recorder.start(1000);
    }
    return true;
  };
  rec.size = () => total;
  rec.stop = () => {
    if (!recorder || !begun) return Promise.resolve("");
    return new Promise((resolve, reject) => {
      const finish = () => {
        const blob = new Blob(chunks, {type: mime || "video/webm"});
        const fr = new FileReader();
        fr.onload = () => {
          const s = String(fr.result || "");
          resolve(s.slice(s.indexOf(",") + 1));
        };
        fr.onerror = () => reject(fr.error);
        fr.readAsDataURL(blob);
      };
      if (recorder.state === "inactive") {
        finish();
        return;
      }
      recorder.onstop = finish;
      try {
        recorder.stop();
      } catch (e) {
        reject(e);
      }
    });
  };
  window.__doryRec = rec;
})();

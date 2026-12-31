(() => {
  let canvas, ctx, stream, recorder, chunks = [], total = 0, mime = "";
  const rec = {};
  rec.start = (width, height) => {
    canvas = document.createElement("canvas");
    canvas.width = width || 1280;
    canvas.height = height || 800;
    ctx = canvas.getContext("2d");
    const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8"];
    mime = types.find(t => MediaRecorder.isTypeSupported(t)) || "video/webm";
    chunks = [];
    total = 0;
    return true;
  };
  const begin = () => {
    stream = canvas.captureStream(30);
    recorder = new MediaRecorder(stream, {mimeType: mime, videoBitsPerSecond: 4000000});
    recorder.ondataavailable = e => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
        total += e.data.size;
      }
    };
    recorder.start(250);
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
    // Capturing from the first image on keeps a black frame out of the video.
    if (!recorder) begin();
    return true;
  };
  rec.size = () => total;
  rec.stop = async () => {
    if (!recorder) return "";
    // Drawing the first image does not mean the encoder has emitted bytes.
    // Keep a still canvas producing frames until a nonempty chunk arrives.
    // Bound the wait and let stop flush any remaining data even on timeout.
    const deadline = Date.now() + 3000;
    do {
      ctx.drawImage(canvas, 0, 0);
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (!total && recorder.state === "recording" && Date.now() < deadline);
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

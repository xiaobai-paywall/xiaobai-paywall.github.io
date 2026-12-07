'use strict';
// 点网页里的添加时，把图片和提示词交给这台电脑上的上传服务，由它写到 GitHub。
(() => {
  const API = 'http://127.0.0.1:8787';

  async function send(path, options) {
    let res;
    try {
      res = await fetch(API + path, options);
    } catch {
      throw new Error('这台电脑的上传服务没开，图片和提示词还没传到 GitHub');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(text || '上传到 GitHub 失败');
    }
  }

  window.HubUpload = {
    image(name, blob) {
      return send('/image', {
        method: 'POST',
        headers: { 'X-Filename': name, 'Content-Type': blob.type || 'application/octet-stream' },
        body: blob,
      });
    },
    gallery(data) {
      return send('/gallery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
    },
    prompts(data) {
      return send('/prompts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
    },
    removeImage(name) {
      return send(`/image/${encodeURIComponent(name)}`, { method: 'DELETE' });
    },
  };
})();

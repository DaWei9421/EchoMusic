const fs = require('fs');
const path = require('path');

class JsonStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    this._timer = null;
    this.load();
  }
  load() {
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      this.data = {};
    }
    return this.data;
  }
  get() {
    return this.data;
  }
  set(data) {
    this.data = data && typeof data === 'object' ? data : {};
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 120);
    return true;
  }
  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (e) { /* ignore write errors */ }
  }
}

module.exports = { JsonStore };

// Loaded only by the E2E server process. Keep the application and mocks on loopback.
const net = require("node:net");
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...args) {
  if (port === 0 && process.send) {
    this.once("listening", () => process.send({ port: this.address().port }));
  }
  return listen.call(this, port, "127.0.0.1", ...args);
};
const send = global.fetch;
global.fetch = (url, opts) => {
  if (new URL(url).hostname !== "127.0.0.1") throw Error("Outside test environment");
  return send(url, { ...opts, redirect: "error" });
};

// Inject one failure immediately before the atomic replacement of the project file.
const fs = require("node:fs");
const rename = fs.promises.rename;
fs.promises.rename = async (from, to) => {
  if (to.endsWith("projects.json") && fs.existsSync("fail-once")) {
    fs.unlinkSync("fail-once");
    throw Error("Simulated storage error");
  }
  return rename(from, to);
};

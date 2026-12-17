'use strict';
// Inference thread: keeps the network off the server's event loop.
const { parentPort, workerData } = require('worker_threads');
const { PolicyNet } = require('./model');

const net = new PolicyNet(workerData.modelPath);
parentPort.postMessage({ type: 'ready', name: net.name });
parentPort.on('message', ({ id, obs, legal }) => {
  try {
    parentPort.postMessage({ id, action: net.best(obs, legal) });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e && e.message || e) });
  }
});

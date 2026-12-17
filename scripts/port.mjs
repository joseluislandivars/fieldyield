import { createServer } from "node:net";

export async function localPort(preferred = 3457) {
  const probe = createServer();
  const available = await new Promise((resolve, reject) => {
    probe.once("error", error => error.code === "EADDRINUSE" ? resolve(false) : reject(error));
    probe.listen(preferred, "127.0.0.1", () => resolve(true));
  });
  if (!available) {
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
  }
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  if (!available) console.log("Port " + preferred + " is busy. Using http://127.0.0.1:" + port);
  return port;
}

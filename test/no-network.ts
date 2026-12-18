import { Socket } from "node:net";

/** Tests never leave this computer: a new version of a service's package could otherwise reach the real service. */
const connect = Socket.prototype.connect as (...a: unknown[]) => Socket;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  // net.connect() passes its arguments on as one array.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  const to = first as { host?: string; port?: unknown; path?: string } | number | string;
  const host = typeof to === "object" ? (to.path ? "localhost" : (to.host ?? "localhost")) : typeof args[1] === "string" ? args[1] : "localhost";
  if (LOCAL.has(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(new Error(`Tests may not connect to ${host}`)));
  return this;
} as typeof Socket.prototype.connect;

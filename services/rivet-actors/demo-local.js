import { createClient } from "rivetkit/client";

const client = createClient("http://127.0.0.1:6420");
const counter = client.counter.getOrCreate(["local-demo"]);
const count = await counter.increment(1);
console.log(JSON.stringify({ key: "local-demo", count }));

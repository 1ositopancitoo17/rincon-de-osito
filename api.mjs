import { getStore } from "@netlify/blobs";
import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

const TIPOS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
const h = s => createHash("sha256").update(s).digest();
const json = (datos, status = 200) => Response.json(datos, { status, headers: { "cache-control": "no-store" } });

async function autorizado(req) {
  const clave = process.env.CLAVE_EDITOR || "";
  let dada = "";
  try { dada = decodeURIComponent(req.headers.get("x-clave") || ""); } catch {}
  const ok = clave.length >= 10 && timingSafeEqual(h(dada), h(clave));
  if (!ok) await new Promise(r => setTimeout(r, 1000)); // frena los intentos al azar
  return ok;
}

// Minichat: cualquiera puede escribir; cada quien edita solo lo suyo
async function mensajes(req, tienda, ip) {
  const claves = async () => (await tienda.list({ prefix: "msg/" })).blobs.map(b => b.key).sort().reverse();
  if (req.method === "GET") {
    const lista = await Promise.all((await claves()).slice(0, 50).map(k => tienda.get(k, { type: "json" })));
    return json(lista.filter(Boolean).map(({ llave, ...m }) => m));
  }
  if (req.method !== "POST") return new Response("No existe", { status: 404 });
  const cuerpo = await req.text();
  if (cuerpo.length > 4000) return json({ error: "Mensaje demasiado largo" }, 413);
  let d;
  try { d = JSON.parse(cuerpo); } catch {}
  const nombre = String(d?.nombre || "").trim().slice(0, 24);
  const texto = String(d?.texto || "").trim().slice(0, 200);
  if (!texto || d.trampa) return json({ error: "Escribe un mensaje" }, 400);
  const limite = "lim/" + h(ip || "").toString("hex").slice(0, 24);
  if (Date.now() - Number(await tienda.get(limite) || 0) < 15000) return json({ error: "Espera unos segundos antes de enviar otro." }, 429);
  await tienda.set(limite, String(Date.now()));

  if (d.id) {
    const clave = "msg/" + d.id;
    const m = (await claves()).includes(clave) && await tienda.get(clave, { type: "json" });
    if (!m || m.llave !== h(String(d.llave)).toString("hex")) return json({ error: "No puedes editar este mensaje" }, 403);
    await tienda.setJSON(clave, { ...m, nombre, texto, editado: true });
    return json({ id: d.id });
  }
  const id = Date.now() + "-" + randomUUID().slice(0, 8), llave = randomUUID();
  await tienda.setJSON("msg/" + id, { id, nombre, texto, icono: randomInt(3), fecha: Date.now(), llave: h(llave).toString("hex") });
  for (const vieja of (await claves()).slice(200)) await tienda.delete(vieja);
  return json({ id, llave });
}

export default async (req, context) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace("/api/", "");
  const tienda = getStore({ name: "rincon", consistency: "strong" });

  if (ruta === "mensajes") return mensajes(req, tienda, context?.ip);
  if (req.method === "GET" && ruta === "datos") {
    return json(await tienda.get("datos", { type: "json" }));
  }
  if (req.method === "GET" && ruta === "img") {
    const id = url.searchParams.get("id") || "";
    const ext = id.split(".")[1];
    const tipo = Object.keys(TIPOS).find(t => TIPOS[t] === ext);
    const datos = tipo && await tienda.get("img/" + id, { type: "arrayBuffer" });
    if (!datos) return new Response("No existe", { status: 404 });
    return new Response(datos, { headers: {
      "content-type": tipo, "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=31536000, immutable",
      "netlify-cdn-cache-control": "public, durable, max-age=31536000, immutable",
      "netlify-vary": "query=id"
    }});
  }

  // Todo lo demás necesita la contraseña
  if (req.method !== "POST") return new Response("No existe", { status: 404 });
  if (!await autorizado(req)) return json({ error: "Contraseña incorrecta" }, 401);
  if (ruta === "acceso") return json({ ok: true });
  if (ruta === "borrar-mensaje") {
    const { id } = await req.json();
    await tienda.delete("msg/" + String(id));
    return json({ ok: true });
  }
  if (ruta === "img") {
    const ext = TIPOS[req.headers.get("content-type")];
    if (!ext) return json({ error: "Formato de imagen no permitido" }, 415);
    const datos = await req.arrayBuffer();
    const id = h(Buffer.from(datos)).toString("hex").slice(0, 32) + "." + ext;
    await tienda.set("img/" + id, datos);
    return json({ url: "/api/img?id=" + id });
  }
  if (ruta === "datos") {
    const datos = await req.json();
    if (!datos || !Array.isArray(datos.obras)) return json({ error: "Datos incompletos" }, 400);
    // Se conserva una copia de la versión anterior
    const anterior = await tienda.get("datos");
    if (anterior) await tienda.set("datos-anterior", anterior);
    await tienda.setJSON("datos", datos);
    return json({ ok: true });
  }
  return new Response("No existe", { status: 404 });
};

export const config = { path: "/api/*" };

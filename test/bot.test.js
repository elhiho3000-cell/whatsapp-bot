// Pruebas del bot sin internet: simula a Claude y a la API de WhatsApp.
// Uso: npm test
// Levanta el servidor real (index.js) en un puerto local con un DATA_DIR temporal.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawnSync } = require("child_process");

const RAIZ = path.join(__dirname, "..");
const SEGUNDA = process.argv[2] === "segunda"; // segundo proceso: comprueba que las pausas sobreviven al reinicio
const DATA_DIR = SEGUNDA ? process.argv[3] : fs.mkdtempSync(path.join(os.tmpdir(), "bot-test-"));
const PORT = SEGUNDA ? 3989 : 3988;
const DUENO = "526670000099";
const CLIENTE_PRUEBA = "999000111";

Object.assign(process.env, {
  PORT: String(PORT), DATA_DIR, DEBOUNCE_MS: "150", OWNER_PHONE: DUENO, ADMIN_TOKEN: "t0k",
  WHATSAPP_TOKEN: "tok-global", WA_TOKEN_PRUEBA: "tok-cliente", PLANTILLA_AVISO: "aviso_dueno",
  CLAUDE_API_KEY: "x", GRAPH_VERSION: "v23.0", PAUSA_HUMANO_HORAS: "12",
});
delete process.env.DRY_RUN;
delete process.env.APP_SECRET;

// ── Claude simulado ──
const llamadasClaude = [];
class ClaudeFalso {
  constructor() {
    this.messages = {
      create: async (req) => {
        llamadasClaude.push(req);
        const ultimo = req.messages[req.messages.length - 1];
        if (Array.isArray(ultimo.content) && ultimo.content.some((b) => b.type === "tool_result")) {
          return { stop_reason: "end_turn", content: [{ type: "text", text: "Listo, ya avisé." }] };
        }
        const texto = Array.isArray(ultimo.content) ? ultimo.content.map((b) => b.text || "").join(" ") : ultimo.content;
        if (/persona/i.test(texto)) {
          return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "transferir_a_humano", input: { motivo: "Pide hablar\ncon alguien" } }] };
        }
        return { stop_reason: "end_turn", content: [{ type: "text", text: "Hola, ¿en qué te ayudo?" }] };
      },
    };
  }
}
ClaudeFalso.APIError = class extends Error {};
ClaudeFalso.RateLimitError = class extends ClaudeFalso.APIError {};
ClaudeFalso.AuthenticationError = class extends ClaudeFalso.APIError {};

// ── WhatsApp (axios) simulado ──
const envios = [];
let fallarTextoAlDueno = !SEGUNDA;
const axiosFalso = {
  post: async (url, body, opts) => {
    envios.push({ url, body, auth: opts?.headers?.Authorization });
    if (fallarTextoAlDueno && body?.type === "text" && body.to === DUENO) {
      const e = new Error("Fuera de la ventana"); e.response = { data: { error: { code: 131047, message: "Re-engagement message" } } }; throw e;
    }
    return { data: { ok: true } };
  },
  get: async () => ({ data: {} }),
};

const fijar = (mod, exp) => { const p = require.resolve(mod, { paths: [RAIZ] }); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp }; };
fijar("@anthropic-ai/sdk", ClaudeFalso);
fijar("axios", Object.assign(axiosFalso, { default: axiosFalso }));

// Cliente de prueba con su propia clave de WhatsApp
const { CLIENTES } = require(path.join(RAIZ, "clientes.js"));
CLIENTES[CLIENTE_PRUEBA] = {
  tipo: "clinica", nombre: "Clínica Prueba", notificarA: DUENO, zonaHoraria: "America/Mazatlan", tokenEnv: "WA_TOKEN_PRUEBA",
  datos: { direccion: "Calle 1", horario: "lunes a viernes 9 a 5", telefono: "667-000-0000", servicios: ["Consulta"] },
};

const log = console.log; const err = console.error; const warn = console.warn;
console.log = () => {}; console.warn = () => {}; console.error = () => {};
process.chdir(RAIZ);
require(path.join(RAIZ, "index.js"));

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
function pedir(metodo, ruta, cuerpo) {
  return new Promise((resolve, reject) => {
    const datos = cuerpo ? JSON.stringify(cuerpo) : null;
    const req = http.request({ host: "127.0.0.1", port: PORT, path: ruta, method: metodo,
      headers: datos ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(datos) } : {} }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve({ status: res.statusCode, body: t }));
    });
    req.on("error", reject); if (datos) req.write(datos); req.end();
  });
}
let n = 0;
const mensaje = (de, texto, phoneId = CLIENTE_PRUEBA) => pedir("POST", "/webhook", {
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, messages: [{ id: "m" + ++n, from: de, type: "text", text: { body: texto } }] } }] }],
});
const eco = (para, phoneId = CLIENTE_PRUEBA) => pedir("POST", "/webhook", {
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "smb_message_echoes", value: { metadata: { phone_number_id: phoneId }, message_echoes: [{ id: "e" + ++n, from: "526670001111", to: para, type: "text", text: { body: "Hola, soy el doctor" } }] } }] }],
});
const textosA = (num) => envios.filter((e) => e.body?.to === num && e.body?.type === "text").map((e) => e.body.text.body);

const pruebas = [];
const prueba = (nombre, fn) => pruebas.push([nombre, fn]);

if (!SEGUNDA) {
  prueba("contesta a 52… aunque WhatsApp mande 521…", async () => {
    await mensaje("5216671112233", "hola"); await espera(600);
    assert.deepStrictEqual(textosA("526671112233"), ["Hola, ¿en qué te ayudo?"]);
    assert.strictEqual(textosA("5216671112233").length, 0);
  });

  prueba("usa la clave de WhatsApp propia del cliente (tokenEnv)", async () => {
    const e = envios.find((x) => x.body?.to === "526671112233");
    assert.strictEqual(e.auth, "Bearer tok-cliente");
    assert.ok(e.url.includes(`/${CLIENTE_PRUEBA}/messages`));
  });

  prueba("transferir pausa al contacto y avisa al dueño con plantilla si la ventana de 24 h está cerrada", async () => {
    await mensaje("5216672223344", "quiero hablar con una persona"); await espera(700);
    const plantilla = envios.find((x) => x.body?.type === "template" && x.body.to === DUENO);
    assert.ok(plantilla, "no se mandó la plantilla al dueño");
    assert.strictEqual(plantilla.body.template.name, "aviso_dueno");
    const variable = plantilla.body.template.components[0].parameters[0].text;
    assert.ok(!variable.includes("\n"), "la variable de la plantilla no puede tener saltos de línea");
    assert.ok(variable.includes("526672223344"));
    assert.strictEqual(plantilla.auth, "Bearer tok-cliente");
  });

  prueba("un contacto pausado ya no recibe respuesta del bot", async () => {
    const antes = llamadasClaude.length;
    await mensaje("5216672223344", "¿sigues ahí?"); await espera(500);
    assert.strictEqual(llamadasClaude.length, antes);
  });

  prueba("si el dueño contesta desde su app (eco), el bot se pausa con ese contacto", async () => {
    await mensaje("5216673334455", "hola"); await espera(500);
    await eco("5216673334455"); await espera(100);
    const antes = llamadasClaude.length;
    await mensaje("5216673334455", "¿y el precio?"); await espera(500);
    assert.strictEqual(llamadasClaude.length, antes, "el bot siguió contestando después del eco");
  });

  prueba("un eco al propio dueño no pausa nada", async () => {
    await eco(DUENO); await espera(400);
    const pausas = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pausas.json"), "utf8"));
    assert.ok(!Object.keys(pausas).some((k) => k.endsWith(":" + DUENO)));
  });

  prueba("las pausas se guardan en disco", async () => {
    await espera(400);
    const pausas = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pausas.json"), "utf8"));
    assert.ok(pausas[`${CLIENTE_PRUEBA}:526672223344`] > Date.now());
    assert.ok(pausas[`${CLIENTE_PRUEBA}:526673334455`] > Date.now());
  });

  prueba("comandos del dueño: #reanudar y #pausa aceptan 10 dígitos", async () => {
    fallarTextoAlDueno = false;
    await mensaje("5216670000099", "#reanudar 667 333 4455"); await espera(300);
    let pausas = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pausas.json"), "utf8"));
    await espera(300);
    pausas = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pausas.json"), "utf8"));
    assert.ok(!pausas[`${CLIENTE_PRUEBA}:526673334455`], "#reanudar no quitó la pausa");
    await mensaje("5216670000099", "#pausa 6675556677"); await espera(400);
    pausas = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pausas.json"), "utf8"));
    assert.ok(pausas[`${CLIENTE_PRUEBA}:526675556677`] > Date.now());
  });

  prueba("/setup-webhook pide waba_id y usa la WABA", async () => {
    let r = await pedir("GET", "/setup-webhook?token=t0k");
    assert.strictEqual(r.status, 400);
    r = await pedir("GET", `/setup-webhook?token=t0k&waba_id=777&phone_number_id=${CLIENTE_PRUEBA}`);
    assert.strictEqual(JSON.parse(r.body).ok, true);
    const e = envios[envios.length - 1];
    assert.ok(e.url.endsWith("/777/subscribed_apps"));
    assert.strictEqual(e.auth, "Bearer tok-cliente");
  });

  prueba("rutas de administración cerradas sin token", async () => {
    for (const ruta of ["/setup-webhook?waba_id=1", "/test-claude", "/admin/registros"]) {
      const r = await pedir("GET", ruta);
      assert.ok([401, 403].includes(r.status), `${ruta} respondió ${r.status}`);
    }
  });

  prueba("demo: info, mensaje y bloqueo de la cuenta de ventas", async () => {
    let r = await pedir("GET", "/demo/info?c=vet-otay");
    assert.strictEqual(r.status, 200);
    r = await pedir("GET", "/demo/info?c=1121554081051619");
    assert.strictEqual(r.status, 404);
    r = await pedir("POST", "/demo/mensaje", { c: "vet-otay", sesion: "sesion-de-prueba-1", texto: "hola", interno: 1 });
    assert.strictEqual(JSON.parse(r.body).respuesta, "Hola, ¿en qué te ayudo?");
    r = await pedir("POST", "/demo/mensaje", { c: "vet-otay", sesion: "x", texto: "hola" });
    assert.strictEqual(r.status, 400);
  });

  prueba("las pausas sobreviven a un reinicio del servidor", async () => {
    await espera(400);
    const r = spawnSync(process.execPath, [__filename, "segunda", DATA_DIR], { encoding: "utf8", timeout: 30000 });
    assert.strictEqual(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  });
} else {
  prueba("(segundo proceso) sigue pausado tras reiniciar", async () => {
    const antes = llamadasClaude.length;
    await mensaje("5216672223344", "hola de nuevo"); await espera(500);
    assert.strictEqual(llamadasClaude.length, antes);
  });
}

(async () => {
  await espera(400);
  let fallas = 0;
  for (const [nombre, fn] of pruebas) {
    try { await fn(); log(`✅ ${nombre}`); }
    catch (e) { fallas++; log(`❌ ${nombre}\n   ${e.message}`); }
  }
  if (!SEGUNDA) log(`\n${pruebas.length - fallas}/${pruebas.length} pruebas pasaron`);
  if (!SEGUNDA) try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
  console.error = err; console.warn = warn;
  process.exit(fallas ? 1 : 0);
})();

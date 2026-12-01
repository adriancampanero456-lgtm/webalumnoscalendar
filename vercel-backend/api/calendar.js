
const API = "https://api.github.com";

const ALLOWED_ORIGIN = "https://webalumnoscalendar.vercel.app";

// Configurar CORS en todas las respuestas.
function setCors(req, res) {
  const origin = req.headers.origin;

  res.setHeader("Vary", "Origin");

  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  }

  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, PUT, OPTIONS"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Accept, Content-Type"
  );

  res.setHeader("Access-Control-Max-Age", "86400");
}

// Comprobar la contraseña de acceso.
async function isAuthorized(req) {
  const expected = (process.env.EDITOR_PASSWORD || "").trim();
  const auth = req.headers.authorization || "";

  const hasBearer = auth.startsWith("Bearer ");
  const supplied = hasBearer ? auth.slice(7).trim() : "";

  console.log("DIAGNÓSTICO LOGIN:", {
    passwordConfigured: expected.length > 0,
    authorizationReceived: auth.length > 0,
    bearerFormat: hasBearer,
    expectedLength: expected.length,
    receivedLength: supplied.length
  });

  if (!expected || !hasBearer) return false;

  if (supplied.length !== expected.length) return false;

  const a = new TextEncoder().encode(supplied);
  const b = new TextEncoder().encode(expected);

  const ah = await crypto.subtle.digest("SHA-256", a);
  const bh = await crypto.subtle.digest("SHA-256", b);

  const av = new Uint8Array(ah);
  const bv = new Uint8Array(bh);

  let diff = 0;

  for (let i = 0; i < av.length; i++) {
    diff |= av[i] ^ bv[i];
  }
  console.log("¿Contraseña coincidente?:", diff === 0);
  return diff === 0;
}

// Leer la configuración de las variables de entorno.
function config() {
  const {
    GITHUB_TOKEN,
    GITHUB_OWNER,
    GITHUB_REPO,
    GITHUB_FILE_PATH
  } = process.env;

  if (
    !GITHUB_TOKEN ||
    !GITHUB_OWNER ||
    !GITHUB_REPO ||
    !GITHUB_FILE_PATH
  ) {
    throw new Error("Missing backend environment configuration");
  }

  return {
    token: GITHUB_TOKEN,
    owner: GITHUB_OWNER,
    repo: GITHUB_REPO,
    path: GITHUB_FILE_PATH
  };
}

// Realizar peticiones a la API de GitHub.
async function githubRequest(path, token, options = {}) {
  return fetch(`${API}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "CalendarioEscolarEditor",
      ...(options.headers || {})
    }
  });
}

export default async function handler(req, res) {

  // 1. Configurar CORS antes de cualquier respuesta.
  setCors(req, res);

  // 2. Resolver el preflight del navegador.
  // OPTIONS no necesita autenticación.
  if (req.method === "OPTIONS") {
    if (req.headers.origin !== ALLOWED_ORIGIN) {
      return res.status(403).end();
    }

    return res.status(204).end();
  }

  // 3. Comprobar la autorización.
  const authorized = await isAuthorized(req);

console.log("RESULTADO FINAL:", {
  authorized,
  method: req.method,
  url: req.url,
  deployment: "CALENDARIO-DEBUG-01"
});

if (!authorized) {
  return res.status(401).json({
    error: "Contraseña incorrecta o sesión no autorizada."
  });
}

console.log("AUTORIZACIÓN SUPERADA");

  // 4. Comprobar el método HTTP.
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT, OPTIONS");

    return res.status(405).json({
      error: "Método no permitido."
    });
  }

  // 5. Leer la configuración.
  let cfg;

  try {
    cfg = config();
  } catch {
    return res.status(500).json({
      error: "El backend no está configurado correctamente."
    });
  }

  const path =
    `/repos/${encodeURIComponent(cfg.owner)}` +
    `/${encodeURIComponent(cfg.repo)}` +
    `/contents/${cfg.path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;

  // ==========================================
  // GET: leer el calendario desde GitHub.
  // ==========================================

  if (req.method === "GET") {
    try {
      const response = await githubRequest(path, cfg.token);
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
  console.error("ERROR DE GITHUB:", {
    status: response.status,
    message: data.message
  });

  return res.status(502).json({
    error: "GitHub no pudo leer el archivo. Código: " + response.status
  });
}

      let binary;

      try {
        binary = atob((data.content || "").replace(/\n/g, ""));
      } catch {
        return res.status(502).json({
          error: "GitHub devolvió un archivo que no se pudo descodificar."
        });
      }

      const bytes = Uint8Array.from(
        binary,
        character => character.charCodeAt(0)
      );

      const content = new TextDecoder("utf-8").decode(bytes);

      return res.status(200).json({
        content,
        sha: data.sha,
        path: cfg.path
      });

    } catch {
      return res.status(502).json({
        error: "Error al conectar con GitHub."
      });
    }
  }

  // ==========================================
  // PUT: actualizar el calendario en GitHub.
  // ==========================================

  let body;

  try {
    body =
      typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body;
  } catch {
    return res.status(400).json({
      error: "JSON no válido."
    });
  }

  if (
    !body ||
    typeof body.content !== "string" ||
    typeof body.sha !== "string" ||
    !body.sha
  ) {
    return res.status(400).json({
      error: "Faltan content o sha."
    });
  }

  if (body.content.length > 100000) {
    return res.status(413).json({
      error: "El archivo es demasiado grande."
    });
  }

  try {
    const bytes = new TextEncoder().encode(body.content);

    let binary = "";

    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(
        ...bytes.subarray(i, i + 8192)
      );
    }

    const encoded = btoa(binary);

    const response = await githubRequest(path, cfg.token, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: "Actualizar calendario escolar desde el panel web",
        content: encoded,
        sha: body.sha
      })
    });

    const result = await response.json().catch(() => ({}));

    // Conflicto: el archivo cambió en GitHub.
    if (response.status === 409 || response.status === 422) {
      return res.status(409).json({
        error:
          "El archivo cambió en GitHub desde que lo abriste. " +
          "Recarga los datos antes de guardar."
      });
    }

    if (!response.ok) {
      return res.status(502).json({
        error: "GitHub no pudo guardar los cambios."
      });
    }

    return res.status(200).json({
      success: true,
      sha: result.content?.sha || ""
    });

  } catch {
    return res.status(502).json({
      error: "Error al conectar con GitHub para guardar los cambios."
    });
  }
}

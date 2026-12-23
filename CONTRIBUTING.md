# Cómo contribuir

Gracias por interesarte en Pásalo. Se aceptan issues y pull requests en español o en inglés.

## Reportar un error o proponer algo

Busca antes si ya existe un issue. Para errores de conexión, indica los navegadores, los sistemas y el tipo de red de cada dispositivo: casi siempre es ahí donde está la causa. Para cambios grandes, abre un issue antes de escribir código.

Los problemas de seguridad se reportan como explica [SECURITY.md](SECURITY.md).

## Preparar el entorno

Requiere Node.js 22.18 o posterior.

```
npm install
npm run dev
```

Abre http://localhost:5173. Para probar sin un celular, abre el enlace del QR en otra pestaña.

## Antes de enviar un pull request

```
npm test
npm run build
```

- Un pull request por cambio, con una explicación de qué resuelve.
- Añade una prueba si cambias la señalización o el protocolo de transferencia.
- Si cambias la conexión, cuenta en qué dispositivos la probaste.
- Evita dependencias nuevas si no son necesarias.

## Dónde hace falta ayuda

- Pruebas con dispositivos reales, sobre todo Safari en iPhone.
- Reanudar una transferencia interrumpida.
- Verificar la identidad del otro dispositivo sin confiar en el servidor de señalización.
- Traducir la interfaz.

Trata a los demás con respeto. No se tolera el acoso ni los ataques personales.

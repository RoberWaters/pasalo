# Pásalo

Envía archivos entre tu PC y tu celular escaneando un código QR. Directo, cifrado y sin registro.

[![CI](https://github.com/RoberWaters/pasalo/actions/workflows/ci.yml/badge.svg)](https://github.com/RoberWaters/pasalo/actions/workflows/ci.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-ffd21f)](LICENSE)

![Pantalla inicial de Pásalo con el código QR](docs/captura.jpg)

> **In English:** Pásalo sends files between your computer and your phone by scanning a QR code. Files travel directly over WebRTC, encrypted, with no accounts and no cloud storage. Issues and pull requests in English are welcome.

> **Estado:** primera versión. Está probada entre navegadores de escritorio; faltan pruebas con celulares reales y con TURN. Si la pruebas, [cuenta cómo te fue](https://github.com/RoberWaters/pasalo/issues).

## Qué hace

- Conecta dos dispositivos con un código QR.
- Envía varios archivos a la vez, en ambas direcciones, también arrastrándolos.
- Pide confirmación antes de recibir.
- Muestra progreso y velocidad, y permite cancelar.
- El enlace caduca al cerrar la sesión.

## Probarlo

Requiere Node.js 22.18 o posterior.

```
git clone https://github.com/RoberWaters/pasalo.git
cd pasalo
npm install
npm run build
npm start
```

Abre http://localhost:3000 en la PC y escanea el código con el celular, con los dos en la misma red Wi-Fi. Si el celular no carga la página, revisa que el firewall permita conexiones entrantes a Node.js. Si el QR lleva una IP equivocada (por una VPN, por ejemplo), define `LAN_IP`.

Para desarrollar, `npm run dev` levanta la interfaz y la señalización juntas en http://localhost:5173. `npm test` ejecuta las pruebas.

## Cómo funciona

1. La PC abre un WebSocket y el servidor crea una sala con un identificador aleatorio de 128 bits. El QR lo lleva en el fragmento del enlace (`#…`).
2. El celular entra en la sala. El servidor reenvía entre ambos los mensajes de negociación de WebRTC y no admite a un tercero.
3. Se abre un DataChannel entre los dos y los archivos viajan por él en trozos de 64 KB, cifrados con DTLS.

| Archivo | Función |
| --- | --- |
| `server/signaling.ts` | Salas, reenvío de señales y credenciales TURN |
| `server/index.ts` | Servidor de producción |
| `src/session.ts` | Conexión WebRTC |
| `src/transfer.ts` | Protocolo de archivos: oferta, control de flujo, progreso y cancelación |
| `src/App.tsx` | Interfaz |

## Publicarlo

Hace falta un servidor que mantenga procesos de Node.js y admita WebSocket, detrás de HTTPS. Las salas viven en memoria, así que debe ser una sola instancia.

Algunas redes no permiten la conexión directa. Para esos casos configura un servidor TURN, como [coturn](https://github.com/coturn/coturn), con las variables de [.env.example](.env.example). Los datos pasan por él cifrados.

## Límites

- El servidor no ve los archivos, pero hay que confiar en él para la negociación: uno malicioso podría interponerse entre los dispositivos.
- El navegador guarda lo recibido hasta que termina cada archivo, así que el tamaño máximo depende del dispositivo.
- Si el celular bloquea la pantalla o cambia de aplicación, el sistema puede cortar la transferencia. No se reanuda: hay que enviar el archivo otra vez.

## Contribuir

Toda ayuda es bienvenida: probar en más dispositivos, reportar errores o enviar código. Empieza por [CONTRIBUTING.md](CONTRIBUTING.md). Para vulnerabilidades, consulta [SECURITY.md](SECURITY.md).

## Licencia

[MIT](LICENSE)

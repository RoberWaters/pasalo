# Seguridad

Si encuentras una vulnerabilidad, no abras un issue público. Usa **Security → Report a vulnerability** en este repositorio e incluye los pasos para reproducirla y su impacto.

Solo recibe correcciones la última versión de `main`.

## Qué protege y qué no

- Los archivos viajan cifrados con DTLS, también cuando pasan por TURN.
- El servidor de señalización no recibe archivos, pero participa en la negociación: uno malicioso podría interponerse entre los dispositivos. Es una limitación conocida.
- Quien tenga el enlace puede entrar en la sesión mientras haya una plaza libre. Nada se recibe sin aceptarlo.

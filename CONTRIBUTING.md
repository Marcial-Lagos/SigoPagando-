# Contribuir a SigoPagando-

Usa Node.js 24.16 o posterior de la serie 24. Desde la raíz, ejecuta `node server.js` para abrir el panel y `node --test` para probar tus cambios. No hay paquetes npm que instalar.

Trabaja en una rama y abre un pull request indicando el recorrido del usuario que cambia, cómo se prueba y cualquier limitación. Mantén la interfaz y los mensajes en español. Añade un caso de regresión cuando cambies fechas, importación, permisos, entregas o el ciclo de vida de una orden.

Para proponer un conector, implementa `read` en la interfaz de buzón, devuelve sobres normalizados y usa únicamente fixtures ficticios en las pruebas. Un canal de aviso recibe un identificador estable por envío. Un proveedor de baja necesita un mecanismo oficial documentado, autorización acotada al servicio y ciclo, y un comprobante verificable. El modelo de cuentas locales y cualquier cambio de permisos deben explicarse en el README.

No subas claves, tokens, bases SQLite ni correos privados. Para comunicar un problema de seguridad, contacta al mantenedor de forma privada antes de publicar detalles que afecten a usuarios.

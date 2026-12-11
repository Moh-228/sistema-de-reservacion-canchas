// Configuración del frontend.
// API_URL vacío = mismo origen (CloudFront con comportamiento /api/* → ALB, o nginx local).
// Si la API está en otro dominio, pon aquí su URL, p. ej. 'https://api.canchaya.mx'.
window.CANCHAYA_CONFIG = {
  API_URL: '',
};

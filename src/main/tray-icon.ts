/**
 * 32×32 tray icon: the Claude pet's blocky orange face on a transparent
 * background, so the tray matches the default pet.
 *
 * Embedded as a data URL so the main process needs no asset path in dev or in
 * a packaged build. macOS treats it as a template image (alpha silhouette).
 */
export const TRAY_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAB0ElEQVR42u1Xv0vEMBS+MYpo0TPgj3OXDnYRbnAQJ3GQOjg6uApKh8PBqeA/IM7izf4VBf+B+wMcOnqbi3vkC3klF5u2STsoNPAd6eXlfV+TvJfXwaBvf7WFnAUhZ0nIWdoS8BG4kkchZ18hZ6IjwFfk8uaS/OV8KD4nI/H9sOcFzIUPTUTQREBC5L7EJjQRSRMB2LdWb162EkpA2lhAV+SE/y9gPhmJ23EgMS/Znrrx1gJe400RbS9LoO86bhWgwm4acpYp5DC+OlgVb5e8cPB8NiwI0DcJbOPwAV9KQK7xTGVYIjTGu0vi6XRjATeHa3LSx92OtwDMhQ/4Mv2DU4YlluXxZN0aOu/XW94CMNcW0uCUW4IfKLKd3C4ElPkGZy/ASYBPGDYWcH8U/DKgE0wCfBIRCaBI0gFOEhDD6GJ/RcYrAWECtE3B5Ef3DS6VF2K9AKEKJuuiFrDUBJnGE/W3YW1BQstnplFze+rsXAuSoiSj+0A/QHSxYIwE1Nm5lmRFUYrTW3ZP4D8Q0DP6Njt16TQvSs2yvCxJqSSygBq75mW5sRKzCse5FlJ5hd3M+cNEE5GVZUmVxTJXOx8BacXXTupq5ysC5+HYQORrZ7YfiyGCNk5I/VgAAAAASUVORK5CYII=";

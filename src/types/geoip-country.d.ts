// BI_SERVER_SITE_GEO_v1 - the part of geoip-country this server uses.
declare module "geoip-country" {
  const geoip: { lookup(ip: string): { country: string } | null };
  export default geoip;
}

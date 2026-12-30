import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingIncludes: {
    "/{admin,game,lobby,obserwator,api/game/state,api/segment/one-z-ten}": ["./public/1z10/1_z_10_pytania_104.json"],
    "/{admin,game,lobby,obserwator,api/game/state,api/segment/floor/start,api/segment/floor/configure,api/segment/floor/start-duel,api/segment/floor/advance,api/segment/floor/next,api/segment/floor/image,api/segment/floor/preload}": ["./public/the floor/**/*"],
  },
};

export default nextConfig;

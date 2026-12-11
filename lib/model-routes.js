// Documented model aliases.
//
// The public catalog sells three uncensored models under their own IDs, while the
// upstream serves the abliterated variants. The mapping is the product contract:
// the public ID is what a buyer sends and sees, the upstream ID is what actually
// answers. Keeping it in one module lets the gateway and the catalog agree on it
// without a circular import.

export const UNCENSORED_ROUTES = {
  'glm-5.3-flash-uncensored': 'glm-5.3-flash-abliterated',
  'deepseek-v4.1-flash-1017-uncensored': 'deepseek-v4.1-flash-1017-abliterated',
  'kimi-k3.1-pro-uncensored': 'kimi-k3.1-pro-abliterated',
};

export const PUBLIC_UNCENSORED = new Set(Object.keys(UNCENSORED_ROUTES));

// Reverse map: an upstream abliterated ID is listed publicly as its product ID.
export const UPSTREAM_UNCENSORED = Object.fromEntries(
  Object.entries(UNCENSORED_ROUTES).map(([publicId, upstreamId]) => [upstreamId, publicId]),
);

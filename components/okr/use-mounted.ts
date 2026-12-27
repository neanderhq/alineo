import { useEffect, useRef } from "react";

/** False once the page or dialog that asked has gone, so its late answer changes nothing else. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

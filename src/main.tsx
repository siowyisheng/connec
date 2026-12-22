import "@fontsource/caveat/500.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource-variable/hanken-grotesk";
import "./styles.css";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Home, Join, Message } from "./Home";
import { Room } from "./Room";
import { savedSession, saveSession } from "./session";

export function go(path: string, replace = false): void {
  history[replace ? "replaceState" : "pushState"](null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** A private return link carries its key after the #, which browsers never send to a server. */
function readReturnKey(id: string): void {
  const key = location.hash.slice(1);
  if (!key) return;
  if (/^[0-9a-f]{48}$/.test(key) && savedSession(id)?.token !== key) {
    saveSession({ id, token: key, you: "", them: null, at: Date.now() });
  }
  history.replaceState(null, "", location.pathname);
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);

  const [, kind, id] = path.split("/");
  if (kind === "s" && id) {
    readReturnKey(id);
    const saved = savedSession(id);
    if (saved) return <Room key={id} saved={saved} />;
    return (
      <Message title="This sheet isn’t on this device">
        Open it with your private return link, or from the device you started on.
      </Message>
    );
  }
  if (kind === "j" && id) return <Join key={id} id={id} />;
  return <Home />;
}

render(<App />, document.getElementById("app")!);

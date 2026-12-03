(function () {
  const source = "modora";
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("injection/main-world.js");
  script.dataset.modora = source;
  (document.documentElement || document.head).appendChild(script);
  script.remove();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "modora-page") return;
    chrome.runtime.sendMessage(event.data)
      .then((result) => {
        window.postMessage(
          {
            source,
            target: "modora-page",
            requestId: event.data.requestId,
            ...(result || {
              ok: false,
              error: {
                name: "LLMError",
                code: "RUNTIME_UNAVAILABLE",
                message: "Modora 运行时无响应",
                retryable: false
              }
            })
          },
          "*"
        );
      })
      .catch((error) => {
        window.postMessage(
          {
            source,
            target: "modora-page",
            requestId: event.data.requestId,
            ok: false,
            error: {
              name: "LLMError",
              code: "RUNTIME_UNAVAILABLE",
              message: error?.message || "Modora 运行时不可用",
              retryable: false
            }
          },
          "*"
        );
      });
  });
})();

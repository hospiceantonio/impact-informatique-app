(() => {
  if (location.protocol !== "file:") return;
  const call = (data) => window.webkit.messageHandlers.bizzoo.postMessage(data);
  window.BizzooIOS = {
    enregistrerFichier: (name, base64, type) => call({ action: "share", name, base64, type }),
    /* (4.10.0) La page a démarré : les écrans mis à jour depuis le site marchent. */
    ecransVivants: () => { call({ action: "vivants" }).catch(() => {}); },
  };
  Object.defineProperty(navigator, "geolocation", { value: {
    getCurrentPosition: (success, failure) => {
      call({ action: "position" }).then(success).catch((error) => {
        if (failure) failure({ code: 1, message: String(error) });
      });
    },
  }, configurable: true });
})();

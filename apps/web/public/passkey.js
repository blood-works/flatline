// All account creation and sign-in require a verified discoverable credential.
const form = document.getElementById("passkey");
if (form) {
  const button = form.querySelector("button");
  const alert = form.querySelector('[role="alert"]');
  const status = form.querySelector('[role="status"]');
  const signup = form.dataset.kind === "signup";
  let step = signup ? "email" : "login";
  let registration;
  const show = message => {
    alert.textContent = message;
    alert.hidden = false;
  };
  const bytes = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  const base64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  async function post(step, value) {
    const res = await fetch("/api/access/" + step, {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: {"Content-Type":"application/json"}, body: JSON.stringify(value)
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "verification failed");
    return body;
  }
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
    show("Passkeys require a compatible browser and a secure connection.");
  } else {
    button.disabled = false;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      alert.hidden = true;
      try {
        if (step === "email") {
          await post("email", {email:form.elements.email.value.trim()});
          form.elements.email.readOnly = true;
          form.querySelector("#verification").hidden = false;
          form.querySelector("#restart").hidden = false;
          form.elements.code.required = true;
          status.textContent = "Check your email for your verification code.";
          button.textContent = "Verify email →";
          step = "code";
          form.elements.code.focus();
          return;
        }
        if (step === "code") {
          registration = await post("options", {
            kind:"signup", code:form.elements.code.value, company:form.elements.company.value.trim()
          });
          registration.challenge = bytes(registration.challenge);
          registration.user.id = bytes(registration.user.id);
          form.elements.code.required = false;
          form.elements.code.value = "";
          form.querySelector("#verification").hidden = true;
          form.elements.company.readOnly = true;
          status.textContent = "Email verified. Create a passkey on this device to finish signup.";
          button.textContent = "Create passkey →";
          step = "passkey";
          return;
        }
        const options = signup ? registration : await post("options", {kind:"login"});
        if (!signup) options.challenge = bytes(options.challenge);
        const key = signup ? await navigator.credentials.create({publicKey:options})
                           : await navigator.credentials.get({publicKey:options});
        const reply = key.response;
        const response = signup
          ? {attestationObject:base64(reply.attestationObject),transports:reply.getTransports?.() || []}
          : {authenticatorData:base64(reply.authenticatorData),signature:base64(reply.signature),userHandle:base64(reply.userHandle)};
        response.clientDataJSON = base64(reply.clientDataJSON);
        const result = await post("verify", {credential:{
          id:key.id,rawId:base64(key.rawId),type:key.type,response,
          clientExtensionResults:key.getClientExtensionResults()
        }});
        if (!result.verified) throw new Error("verification failed");
        // Keep OAuth consent parameters, never follow an arbitrary return URL.
        window.location.reload();
      } catch (error) {
        const messages = {
          invalid_email:"Check the email address and try again.",
          invalid_code:"The code is incorrect, used or expired. Check the code or request a new one.",
          already_registered:"This email already has a passkey. Use the sign-in link below.",
          credential_already_registered:"This account already exists. Sign in with your saved passkey.",
          challenge_expired:"This request expired. Restart signup or sign in again.",
          rate_limited:"Too many attempts. Wait before trying again."
        };
        show(Object.hasOwn(messages,error.message) ? messages[error.message] :
          step === "email" ? "We couldn’t send an email. Please try again later." :
          error.name === "NotAllowedError" ? "Passkey verification was cancelled or unavailable. Try again on a compatible device." :
          "Verification failed. Try again in this tab.");
      } finally {
        button.disabled = false;
      }
    });
  }
}

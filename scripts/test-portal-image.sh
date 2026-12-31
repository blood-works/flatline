#!/bin/sh
# Probe the live Vessel listener without publishing a port on the build host.
set -eu
container=$(docker run --detach --network none "$1")
trap 'docker rm --force "$container" >/dev/null' EXIT

# The portal image already includes Node. Request through HTTP so a misplaced
# file, missing route or HTML fallback fails the same way it would for a user.
get() {
    docker exec "$container" node --input-type=module -e '
        const response = await fetch("http://127.0.0.1:3000" + process.argv[1], {
            redirect: "error", signal: AbortSignal.timeout(10000)
        });
        if (response.status !== 200) throw Error(process.argv[1] + " " + response.status);
        process.stdout.write(Buffer.from(await response.arrayBuffer()));
    ' "$1"
}

tries=0
until get /api/health >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -ge 20 ]; then
        docker logs "$container" >&2
        exit 1
    fi
    sleep 1
done
get /flatline_sim.wasm | node -e 'new WebAssembly.Module(require("node:fs").readFileSync(0))'
get /install.sh | cmp - apps/web/public/install.sh
get /cli-release.pub | cmp - apps/web/public/cli-release.pub
for dir in apps/web/public/cli/*; do
    target=$(basename "$dir")
    read -r seq _ _ _ digest < "$dir/manifest"
    get "/cli/$target/manifest" | cmp - "$dir/manifest"
    get "/cli/$target/manifest.sig" | cmp - "$dir/manifest.sig"
    actual=$(get "/cli/$target/$seq.tar.gz" | sha256sum)
    test "${actual%% *}" = "$digest"
done
get /api/source/retail.order-fulfilment | cmp - packages/sim-core/flows.blood
get /api/source/resilience.backoff | cmp - apps/demo/sync_stack_tests.blood
echo "Verified packaged WASM, installer, signed archives and catalogue source routes"

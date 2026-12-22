#!/bin/bash
# after.sh <unit,unit> <command...> : runs a command once detached ones have ended (one job on the key at a time)
for u in ${1//,/ }; do while systemctl --user is-active --quiet $u; do sleep 2; done; done; shift; exec "$@"

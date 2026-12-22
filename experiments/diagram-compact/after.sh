#!/bin/bash
# after.sh <unit> <command...> : runs a command once a detached one has ended (one job on the key at a time)
while systemctl --user is-active --quiet $1; do sleep 2; done; shift; exec "$@"

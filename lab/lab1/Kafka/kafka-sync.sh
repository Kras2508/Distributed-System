#!/bin/bash
# Sync kafka pod IPs into /etc/hosts of this machine (master) and of the worker.
# usage: ./kafka-sync.sh 2     (or 3 after scaling to three brokers)
# override the worker login with: WORKER_USER=name ./kafka-sync.sh 3
N=${1:-2}
WORKER_USER=${WORKER_USER:-qbao}
WORKER_HOST=${WORKER_HOST:-worker}

HOSTS_LINES=""
for ((i = 0; i < N; i++)); do
  ip=$(kubectl get pod kafka-$i -n kafka -o jsonpath='{.status.podIP}')
  if [ -z "$ip" ]; then
    echo "kafka-$i has no IP yet, wait until the pod is Running" >&2
    exit 1
  fi
  HOSTS_LINES+="$ip kafka-$i kafka-$i.kafka-service.kafka.svc.cluster.local"$'\n'
done

# master
# also drops junk number-only lines and makes sure the file ends with a newline
sudo sed -i -e '/kafka-[0-9]/d' -e '/^[0-9][0-9]*$/d' -e '$a\' /etc/hosts
printf '%s' "$HOSTS_LINES" | sudo tee -a /etc/hosts > /dev/null

# worker: copy the lines over first, then run sudo with a real terminal so it can ask for the password
TMP=$(mktemp)
printf '%s' "$HOSTS_LINES" > "$TMP"
scp -q "$TMP" "$WORKER_USER@$WORKER_HOST:/tmp/kafka-hosts.txt"
rm -f "$TMP"
ssh -t "$WORKER_USER@$WORKER_HOST" \
  'sudo sed -i -e "/kafka-[0-9]/d" -e "/^[0-9][0-9]*\$/d" -e "\$a\\" /etc/hosts && sudo tee -a /etc/hosts < /tmp/kafka-hosts.txt > /dev/null; rm -f /tmp/kafka-hosts.txt'

NAMES=$(seq -s ' ' -f 'kafka-%g' 0 $((N - 1)))
echo "--- master ---"
getent hosts $NAMES
echo "--- worker ---"
ssh "$WORKER_USER@$WORKER_HOST" "getent hosts $NAMES"

#!/bin/bash
# Sync kafka pod IPs into /etc/hosts of this machine (master) and of the worker.
# usage: ./kafka-sync.sh 2     (or 3 after scaling to three brokers)
# override the worker login with: WORKER_USER=name ./kafka-sync.sh 3
N=${1:-2}
WORKER_USER=${WORKER_USER:-qbao}
WORKER_HOST=${WORKER_HOST:-worker}

LINES=""
for ((i = 0; i < N; i++)); do
  ip=$(kubectl get pod kafka-$i -n kafka -o jsonpath='{.status.podIP}')
  if [ -z "$ip" ]; then
    echo "kafka-$i has no IP yet, wait until the pod is Running" >&2
    exit 1
  fi
  LINES+="$ip kafka-$i kafka-$i.kafka-service.kafka.svc.cluster.local"$'\n'
done

# master
sudo sed -i '/kafka-[0-9]/d' /etc/hosts
printf '%s' "$LINES" | sudo tee -a /etc/hosts > /dev/null

# worker
printf '%s' "$LINES" | ssh -t "$WORKER_USER@$WORKER_HOST" \
  'sudo sed -i "/kafka-[0-9]/d" /etc/hosts; sudo tee -a /etc/hosts > /dev/null'

NAMES=$(seq -s ' ' -f 'kafka-%g' 0 $((N - 1)))
echo "--- master ---"
getent hosts $NAMES
echo "--- worker ---"
ssh "$WORKER_USER@$WORKER_HOST" "getent hosts $NAMES"

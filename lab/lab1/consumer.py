import os

from confluent_kafka import Consumer, KafkaError

# override with: BOOTSTRAP=kafka-0:9092,kafka-1:9092,kafka-2:9092 TOPIC=lab-1-ex python consumer.py
BOOTSTRAP = os.environ.get('BOOTSTRAP', 'kafka-0:9092,kafka-1:9092')
TOPIC = os.environ.get('TOPIC', 'lab-1')

# use earliest to fetch all data and latest to fetch new data only
conf = {
    'bootstrap.servers': BOOTSTRAP,
    'group.id': 'test-group',
    'auto.offset.reset': 'earliest',
}

consumer = Consumer(conf)
consumer.subscribe([TOPIC])
try:
    while True:
        msg = consumer.poll(1.0)  # timeout in seconds
        if msg is None:
            continue
        if msg.error():
            print(f"Error: {msg.error()}")
            break
        print(f"Received message: {msg.value().decode('utf-8')} from {msg.topic()} "
              f"[{msg.partition()}] at offset {msg.offset()}")
except KeyboardInterrupt:
    print("Stopping consumer")
finally:
    consumer.close()

import os

from confluent_kafka import Producer

# override with: BOOTSTRAP=kafka-0:9092,kafka-1:9092,kafka-2:9092 TOPIC=lab-1-ex python producer.py
BOOTSTRAP = os.environ.get('BOOTSTRAP', 'kafka-0:9092,kafka-1:9092')
TOPIC = os.environ.get('TOPIC', 'lab-1')

conf = {'bootstrap.servers': BOOTSTRAP}
producer = Producer(conf)


def delivery_report(err, msg):
    if err is not None:
        print(f"Delivery failed: {err}")
    else:
        print(f"Message delivered to {msg.topic()} [{msg.partition()}]")


for i in range(10):
    message = f'Hello Kafka {i}'
    producer.produce(TOPIC, message.encode('utf-8'), callback=delivery_report)
    producer.poll(0)  # trigger delivery callback

producer.flush()  # wait for all messages to be delivered

#!/usr/bin/env python3
# Test 2: Array operations
import time

start = time.time()
arr = []
for i in range(10000):
    arr.append(i)

total = 0
for x in arr:
    total += x
end = time.time()

print(f"Array length: {len(arr)}")
print(f"Sum: {total}")
print(f"Time: {(end - start) * 1000:.2f} ms")

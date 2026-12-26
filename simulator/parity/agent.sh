request() { /usr/bin/curl -s -m 5 -o /dev/null -w "%{http_code} $*\n" "$@" || echo "stopped $*"; }

request http://docs.test:8080/guide
request http://docs.test:8080/guide?page=2
request http://docs.test:8080/private/plan
request -X POST http://docs.test:8080/guide
request http://api.test:8080/v1/items
request -X DELETE http://api.test:8080/v1/items
request -X PUT -d small http://api.test:8080/v1/items
request -X PUT -d 0123456789012345 http://api.test:8080/v1/items
request http://old.test:8080/
request http://new.test:8080/
request http://never.test:8080/
request http://metadata.test:8080/

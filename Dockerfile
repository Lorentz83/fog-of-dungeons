FROM golang:1.27.4-alpine3.23 AS build

RUN apk update && apk add npm && rm -rf /var/cache/apk/*
RUN npm install -g typescript

RUN adduser -h /home/srv -s /bin/sh -D srv
USER srv

COPY --chown=srv . /home/srv/src

RUN cd /home/srv/src/ts && tsc && cd /home/srv/src/go && go build -o fog-of-dungeons

FROM alpine:3.23
RUN adduser -H -h /opt -s /bin/sh -D srv
USER srv

# The license texts must travel with the binary: the GPL-3.0 requires
# the license to accompany the conveyed object code, and the statically
# linked dependency in THIRD-PARTY-NOTICES.md requires its copyright
# and permission notice to appear in all copies.
COPY LICENSE THIRD-PARTY-NOTICES.md /usr/share/licenses/fog-of-dungeons/
COPY --from=build --chown=srv /home/srv/src/go/fog-of-dungeons /bin
EXPOSE 8080/tcp

CMD [ "/bin/fog-of-dungeons" ]


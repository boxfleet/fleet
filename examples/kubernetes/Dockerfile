FROM public.ecr.aws/amazonlinux/amazonlinux:2023
RUN echo 'agent:x:991:' >> /etc/group && echo 'agent:x:991:991::/work/home:/bin/bash' >> /etc/passwd
ADD box.tar.gz /opt/box/
RUN chmod -R a+rX /opt/box
USER 991:991

'use strict';
const {provision,inspect,refresh,openClient}=require('./device.cjs');
const {build,init,scan}=require('./project.cjs');
module.exports={provision,inspect,refresh,openClient,build,init,scan};
